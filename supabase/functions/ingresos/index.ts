// Piso Libro · ingresos (dic 2026)
// Llena APP y PA de la ficha con la nota de ingreso del Google Doc. Solo cajas vacías; NCX y URO fuera.
// La llama pg_cron (scripts/supabase_ingresos.sql) con el token de ingresos_config, por eso va con verify_jwt=false.
// Mientras ingresos_config.activo sea false solo guarda la propuesta en ingresos_notas y no toca ninguna ficha.
// Secreto necesario: ANTHROPIC_API_KEY (Supabase → Edge Functions → Secrets).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.46.1";
import Anthropic from "npm:@anthropic-ai/sdk@1.25.0";
import { cruzar, partir } from "./parser.mjs";
import { anonimo, cajas, ESQUEMA, revisar, SISTEMA } from "./resumen.mjs";

const POR_VUELTA = 4;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "Usa POST" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: cfg, error: eCfg } = await db.from("ingresos_config").select("*").eq("id", 1).single();
  if (eCfg || !cfg) return json(500, { error: "Sin configuración" });
  if (req.headers.get("x-ingresos-token") !== cfg.token) return json(401, { error: "No autorizado" });
  const { prueba = false } = await req.json().catch(() => ({}));
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return json(503, { error: "Falta ANTHROPIC_API_KEY" });

  const [{ data: pac, error: e1 }, { data: fichas, error: e2 }, { data: previas, error: e3 }] = await Promise.all([
    db.from("patients").select("id,cama,nombre,exp,edad,esp,ingreso,created_at"),
    db.from("notes").select("patient_id,app,pa"),
    db.from("ingresos_notas").select("patient_id,estado,huella,aplicada_en,intentos"),
  ]);
  if (e1 || e2 || e3) return json(500, { error: "No se pudo leer la base" });

  const textos: string[] = [], fallas: string[] = [];
  for (const id of cfg.docs as string[]) {
    const r = await fetch(`https://docs.google.com/document/d/${id}/export?format=txt`, { signal: AbortSignal.timeout(40000) }).catch(() => null);
    const t = r?.ok ? await r.text() : "";
    if (t.length > 500 && !/^\s*<(!doctype|html)/i.test(t)) textos.push(t); else fallas.push(id);
  }
  // Con un documento sin leer podría faltar la nota más reciente: mejor esperar a la siguiente vuelta.
  if (fallas.length) return json(502, { error: "Documento sin leer", fallas });

  const ficha = new Map((fichas ?? []).map((n) => [n.patient_id, n]));
  const previa = new Map((previas ?? []).map((n) => [n.patient_id, n]));
  const ia = new Anthropic();
  const cuenta: Record<string, number> = {};
  const suma = (k: string) => { cuenta[k] = (cuenta[k] ?? 0) + 1; };
  const tareas: Promise<void>[] = [];
  for (const x of cruzar(pac ?? [], textos.flatMap((t) => partir(t)))) {
    const f = ficha.get(x.p.id), v = previa.get(x.p.id);
    const falta = !String(f?.app ?? "").trim() || !String(f?.pa ?? "").trim();
    if (v?.aplicada_en || (!falta && !prueba)) { suma("sin_cambio"); continue; }
    if (x.estado !== "ok") {
      suma(x.estado);
      if (x.estado === "revisar") await db.from("ingresos_notas").upsert({ patient_id: x.p.id, cama: x.p.cama, estado: "revisar", porque: x.porque, actualizada_en: new Date().toISOString() });
      continue;
    }
    const fuente = anonimo(x.nota.cuerpo, x.p.nombre);
    const huella = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fuente + SISTEMA))), (b) => b.toString(16).padStart(2, "0")).join("");
    const misma = v?.huella === huella;
    if (misma && v?.estado === "propuesta") {
      if (cfg.activo && falta && !prueba) { const { error } = await db.rpc("ingresos_aplicar", { p_id: x.p.id }); suma(error ? "error" : "aplicada"); } else suma("sin_cambio");
      continue;
    }
    const intentos = misma ? (v?.intentos ?? 0) + 1 : 1;
    if (intentos > 3) { suma("agotada"); continue; }
    if (tareas.length >= POR_VUELTA) { suma("siguiente_vuelta"); continue; }
    // Cada nota va por su cuenta y al mismo tiempo: una lenta no detiene a las demás.
    tareas.push((async () => {
      const fila: Record<string, unknown> = { patient_id: x.p.id, cama: x.p.cama, huella, intentos, fecha_nota: x.nota.fecha, actualizada_en: new Date().toISOString(), porque: null };
      try {
        const m = await ia.messages.create({
          model: cfg.modelo, max_tokens: 16000, system: SISTEMA,
          output_config: { effort: "medium", format: { type: "json_schema", schema: ESQUEMA } },
          messages: [{ role: "user", content: `<nota>\n${fuente}\n</nota>` }],
        });
        if (m.stop_reason !== "end_turn") throw new Error("sin respuesta útil: " + m.stop_reason);
        const r = JSON.parse(m.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
        const mal = revisar(r, fuente);
        if (mal.length) Object.assign(fila, { estado: "rechazada", porque: mal.join("; ") });
        else Object.assign(fila, { estado: "propuesta", ...cajas(r, x.nota) });
      } catch (e) {
        // Sin saldo, clave mala o servicio saturado no es culpa de la nota: no gasta intentos.
        const api = e instanceof Anthropic.APIError;
        Object.assign(fila, { estado: "error", porque: api ? `servicio de IA ${e.status ?? "sin conexión"}` : String((e as Error).message).slice(0, 200), intentos: api ? intentos - 1 : intentos });
      }
      const { error } = await db.from("ingresos_notas").upsert(fila);
      if (!error && fila.estado === "propuesta" && cfg.activo && falta && !prueba) {
        const { error: e } = await db.rpc("ingresos_aplicar", { p_id: x.p.id });
        suma(e ? "error" : "aplicada");
      } else suma(error ? "error" : String(fila.estado));
    })());
  }
  await Promise.all(tareas);
  return json(200, { activo: cfg.activo, prueba, ...cuenta });
});
