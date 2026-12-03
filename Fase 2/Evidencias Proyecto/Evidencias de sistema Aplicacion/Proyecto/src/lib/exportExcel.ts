import { SupabaseClient } from "@supabase/supabase-js";
import { isWebpayMethod } from "@/lib/webpay";
import { identidadDocente } from "@/lib/identidadDocente";

/**
 * Utilidades para exportación de datos a hojas de cálculo compatibles con Microsoft Excel y Google Sheets.
 * Utiliza codificación UTF-8 con BOM (\uFEFF) y directiva 'sep=;' para que Excel en Windows
 * abra el archivo automáticamente en columnas separadas y con todos los acentos y 'ñ' legibles.
 */

export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]): void {
  // Directiva para forzar a Excel en Windows a usar punto y coma como separador de columnas
  const separatorDirective = "sep=;\n";

  const escapeCell = (val: string | number | null | undefined): string => {
    if (val === null || val === undefined) return '""';
    const celda = typeof val === "string" && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(val) ? "'" + val : String(val);
    const str = celda.replace(/"/g, '""');
    // Envolver siempre en comillas para proteger comas, saltos de línea y puntos y coma
    return `"${str}"`;
  };

  const headerLine = headers.map(escapeCell).join(";");
  const dataLines = rows.map((row) => row.map(escapeCell).join(";")).join("\n");

  const fullContent = "\uFEFF" + separatorDirective + headerLine + "\n" + dataLines;

  const blob = new Blob([fullContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Extrae y formatea metadatos de Webpay Plus y transferencias desde comprobante_url
 */
export function parseComprobanteInfo(comprobanteUrl: string | null | undefined, _metodoPago?: string | null) {
  void _metodoPago;
  let authCode = "N/A";
  let buyOrder = "N/A";
  let cardNumber = "N/A";
  let paymentType = "N/A";
  let voucherRef = comprobanteUrl || "Sin comprobante";

  if (!comprobanteUrl) {
    return { authCode, buyOrder, cardNumber, paymentType, voucherRef };
  }

  const trimmed = comprobanteUrl.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        auth_code?: unknown;
        buy_order?: unknown;
        card_number?: unknown;
        payment_type?: unknown;
      };
      authCode = parsed.auth_code ? String(parsed.auth_code) : "N/A";
      buyOrder = parsed.buy_order ? String(parsed.buy_order) : "N/A";
      cardNumber = parsed.card_number ? `**** ${parsed.card_number}` : "N/A";
      paymentType = parsed.payment_type === "VN"
        ? "Venta Normal (Débito/Crédito)"
        : (parsed.payment_type ? String(parsed.payment_type) : "Webpay Plus");
      voucherRef = buyOrder !== "N/A" ? `Webpay: ${buyOrder}` : "Webpay Aprobado";
    } catch {
      // Ignorar parse error
    }
  } else if (trimmed.startsWith("TBK:")) {
    const parts = trimmed.split(":");
    if (parts.length >= 3) {
      buyOrder = parts[2] || "N/A";
      voucherRef = `Webpay: ${buyOrder}`;
    }
  } else if (trimmed.startsWith("http")) {
    voucherRef = trimmed;
  }

  return { authCode, buyOrder, cardNumber, paymentType, voucherRef };
}

interface PlanRelation {
  nombre_plan?: string | null;
  precio?: number | null;
  creditos_clases?: number | null;
}

interface SuscripcionRow {
  id: string;
  user_id: string;
  estado?: string | null;
  creditos_restantes?: number | null;
  fecha_inicio?: string | null;
  fecha_fin?: string | null;
  created_at?: string | null;
  planes?: PlanRelation | PlanRelation[] | null;
}

interface PagoRow {
  id: string;
  user_id: string;
  suscripcion_id?: string | null;
  monto?: number | null;
  metodo_pago?: string | null;
  estado?: string | null;
  comprobante_url?: string | null;
  fecha_pago?: string | null;
  created_at?: string | null;
}

interface ReservaRow {
  id_reserva: number;
  id_usuario?: string | null;
  estado_reserva?: string | null;
}

interface ProfileResumen {
  id: string;
  rut?: string | null;
  name?: string | null;
  last_name?: string | null;
  correo?: string | null;
  phone?: string | null;
  contacto_emergencia?: string | null;
  condicion_medica?: string | null;
  created_at?: string | null;
}

function resolvePlan(planes: SuscripcionRow["planes"]): PlanRelation | null {
  if (!planes) return null;
  return Array.isArray(planes) ? (planes[0] ?? null) : planes;
}

function formatMetodoPago(metodoPago: string | null | undefined, emptyLabel = "No registrado"): string {
  if (!metodoPago) return emptyLabel;
  if (isWebpayMethod(metodoPago)) {
    return "Webpay Plus (Transbank)";
  }
  const m = metodoPago.toLowerCase();
  if (m.includes("transferencia")) {
    return "Transferencia Bancaria";
  }
  return metodoPago.charAt(0).toUpperCase() + metodoPago.slice(1);
}

function toClpInteger(value: number | string | null | undefined): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

const ALUMNOS_PAGOS_HEADERS = [
  "RUT",
  "Nombres",
  "Apellidos",
  "Correo Electrónico",
  "Teléfono",
  "Plan",
  "Créditos Restantes",
  "Estado Suscripción",
  "Fecha Inicio Plan",
  "Fecha Vencimiento Plan",
  "Monto (CLP)",
  "Método de Pago",
  "Código Autorización Webpay",
  "N° Orden de Compra",
  "Fecha y Hora Pago",
  "Total Reservas Históricas",
  "Contacto de Emergencia",
  "Condición Médica / Salud",
  "Fecha Registro Alumno"
];

/**
 * Formato de fecha en zona horaria Chile (es-CL)
 */
function formatDateCL(dateVal: string | null | undefined, includeTime = false): string {
  if (!dateVal) return "No registrada";
  try {
    const d = new Date(dateVal);
    if (Number.isNaN(d.getTime())) return "No registrada";
    return includeTime 
      ? d.toLocaleString("es-CL", { timeZone: "America/Santiago" }) 
      : d.toLocaleDateString("es-CL", { timeZone: "America/Santiago" });
  } catch {
    return "No registrada";
  }
}

/**
 * Exporta el registro histórico de Alumnos, Planes y Pagos aprobados (una fila por cada pago/plan realizado)
 */
export async function exportAlumnosYPagosToExcel(supabase: SupabaseClient): Promise<number> {
  const fecha = new Date().toISOString().slice(0, 10);

  // 1. Obtener todos los alumnos registrados en el sistema
  const { data: alumnos, error: alumnosErr } = await supabase
    .from("profiles")
    .select("*")
    .eq("role", "alumno")
    .order("name", { ascending: true });

  if (alumnosErr) throw alumnosErr;

  const alumnosList = (alumnos || []) as ProfileResumen[];
  if (alumnosList.length === 0) {
    downloadCsv(`Reporte_Alumnos_Detallado_${fecha}.csv`, ALUMNOS_PAGOS_HEADERS, []);
    return 0;
  }

  const userIds = alumnosList.map((a) => a.id);

  // 2. Consultar suscripciones, pagos y reservas en paralelo
  const [subsRes, pagosRes, reservasRes] = await Promise.all([
    supabase
      .from("user_suscripciones")
      .select("*, planes(nombre_plan, precio, creditos_clases)")
      .in("user_id", userIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("user_pagos")
      .select("*")
      .in("user_id", userIds)
      .eq("estado", "aprobado")
      .order("fecha_pago", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase
      .from("reserva")
      .select("id_reserva, id_usuario, estado_reserva")
      .in("id_usuario", userIds)
  ]);

  if (subsRes.error) throw subsRes.error;
  if (pagosRes.error) throw pagosRes.error;

  const suscripciones = (subsRes.data || []) as SuscripcionRow[];
  const pagos = (pagosRes.data || []) as PagoRow[];
  const reservas = (reservasRes.data || []) as ReservaRow[];

  // Mapear por suscripción y por alumno
  const subsById = new Map<string, SuscripcionRow>();
  const subsByAlumno = new Map<string, SuscripcionRow[]>();
  suscripciones.forEach((s) => {
    subsById.set(s.id, s);
    if (!subsByAlumno.has(s.user_id)) subsByAlumno.set(s.user_id, []);
    subsByAlumno.get(s.user_id)!.push(s);
  });

  const pagosByAlumno = new Map<string, PagoRow[]>();
  pagos.forEach((p) => {
    if (!pagosByAlumno.has(p.user_id)) pagosByAlumno.set(p.user_id, []);
    pagosByAlumno.get(p.user_id)!.push(p);
  });

  const reservasCountByAlumno = new Map<string, number>();
  reservas.forEach((r) => {
    if (r.id_usuario && r.estado_reserva !== "cancelada") {
      reservasCountByAlumno.set(r.id_usuario, (reservasCountByAlumno.get(r.id_usuario) || 0) + 1);
    }
  });

  const rows: (string | number | null | undefined)[][] = [];

  const buildRow = (
    alumno: ProfileResumen,
    totalReservas: number,
    sub: SuscripcionRow | undefined,
    pago: PagoRow | undefined
  ): (string | number)[] => {
    const planObj = resolvePlan(sub?.planes);
    const plan = planObj?.nombre_plan || (sub ? "Plan Activo" : "Sin Plan");
    const creditos = sub?.creditos_restantes ?? 0;
    const estadoSub = sub?.estado
      ? (sub.estado.charAt(0).toUpperCase() + sub.estado.slice(1))
      : "Sin Suscripción";

    const fechaInicioPlan = formatDateCL(sub?.fecha_inicio);
    const fechaVencePlan = formatDateCL(sub?.fecha_fin);
    const montoClp = pago
      ? toClpInteger(pago.monto ?? planObj?.precio ?? 0)
      : toClpInteger(planObj?.precio ?? 0);
    const metodo = formatMetodoPago(pago?.metodo_pago);
    const fechaPago = pago
      ? formatDateCL(pago.fecha_pago || pago.created_at, true)
      : (sub ? formatDateCL(sub.fecha_inicio || sub.created_at, true) : "No registrada");
    const tbk = parseComprobanteInfo(pago?.comprobante_url, pago?.metodo_pago);

    return [
      alumno.rut || "No registrado",
      alumno.name || "Sin nombre",
      alumno.last_name || "",
      alumno.correo || "Sin correo",
      alumno.phone || "No registrado",
      plan,
      creditos,
      estadoSub,
      fechaInicioPlan,
      fechaVencePlan,
      montoClp,
      metodo,
      tbk.authCode,
      tbk.buyOrder,
      fechaPago,
      totalReservas,
      alumno.contacto_emergencia || "No registrado",
      alumno.condicion_medica || "Ninguna registrada",
      formatDateCL(alumno.created_at)
    ];
  };

  alumnosList.forEach((alumno) => {
    const userSubs = subsByAlumno.get(alumno.id) || [];
    const userPagos = [...(pagosByAlumno.get(alumno.id) || [])].sort((a, b) => {
      const dateA = new Date(a.fecha_pago || a.created_at || 0).getTime();
      const dateB = new Date(b.fecha_pago || b.created_at || 0).getTime();
      return dateB - dateA;
    });
    const totalReservas = reservasCountByAlumno.get(alumno.id) || 0;
    const coveredSubIds = new Set<string>();
    let emittedForAlumno = 0;

    // 1. Emitir una fila por cada pago real aprobado (ej. plan de enero y plan de febrero en filas distintas)
    userPagos.forEach((pago) => {
      const sub = pago.suscripcion_id ? subsById.get(pago.suscripcion_id) : undefined;
      if (sub) coveredSubIds.add(sub.id);
      rows.push(buildRow(alumno, totalReservas, sub, pago));
      emittedForAlumno++;
    });

    // 2. Emitir filas para suscripciones reales (activas/vencidas) creadas sin registro en user_pagos
    userSubs
      .filter((s) => !coveredSubIds.has(s.id) && (s.estado === "activa" || s.estado === "vencida"))
      .forEach((sub) => {
        rows.push(buildRow(alumno, totalReservas, sub, undefined));
        emittedForAlumno++;
      });

    // 3. Si el alumno aún no tiene pagos ni planes reales, mostrarlo con "Sin Plan"
    if (emittedForAlumno === 0) {
      rows.push(buildRow(alumno, totalReservas, undefined, undefined));
    }
  });

  downloadCsv(`Reporte_Alumnos_Detallado_${fecha}.csv`, ALUMNOS_PAGOS_HEADERS, rows);

  return rows.length;
}

const HISTORIAL_PAGOS_HEADERS = [
  "ID Transacción",
  "Fecha y Hora Pago",
  "RUT Alumno",
  "Nombres",
  "Apellidos",
  "Correo Electrónico",
  "Teléfono",
  "Plan",
  "Monto (CLP)",
  "Método de Pago",
  "Estado Pago",
  "Código Autorización Transbank",
  "N° Orden de Compra",
  "Tipo de Pago",
  "Referencia / Voucher"
];

/**
 * Exporta el historial detallado de todas las transacciones y pagos (Webpay y Transferencias)
 */
export async function exportHistorialPagosToExcel(supabase: SupabaseClient): Promise<number> {
  const fecha = new Date().toISOString().slice(0, 10);

  // 1. Consultar todos los pagos registrados
  const { data: pagos, error: pagosErr } = await supabase
    .from("user_pagos")
    .select(`
      id,
      user_id,
      suscripcion_id,
      monto,
      metodo_pago,
      estado,
      comprobante_url,
      fecha_pago,
      created_at
    `)
    .order("created_at", { ascending: false });

  if (pagosErr) throw pagosErr;

  const pagosList = ((pagos || []) as PagoRow[]).filter(
    (p) => !(isWebpayMethod(p.metodo_pago) && p.estado !== "aprobado")
  );
  if (pagosList.length === 0) {
    downloadCsv(`Historial_Transacciones_Pagos_${fecha}.csv`, HISTORIAL_PAGOS_HEADERS, []);
    return 0;
  }

  // 2. Obtener los perfiles de los usuarios involucrados
  const userIds = Array.from(new Set(pagosList.map((p) => p.user_id).filter(Boolean)));
  const subIds = Array.from(new Set(pagosList.map((p) => p.suscripcion_id).filter((id): id is string => Boolean(id))));

  const [profilesRes, subsRes] = await Promise.all([
    supabase.from("profiles").select("id, rut, name, last_name, correo, phone").in("id", userIds),
    subIds.length > 0
      ? supabase.from("user_suscripciones").select("id, planes(nombre_plan, precio)").in("id", subIds)
      : Promise.resolve({ data: [] as Pick<SuscripcionRow, "id" | "planes">[], error: null })
  ]);

  const profilesMap = new Map<string, ProfileResumen>();
  ((profilesRes.data || []) as ProfileResumen[]).forEach((p) => profilesMap.set(p.id, p));

  const subsMap = new Map<string, Pick<SuscripcionRow, "id" | "planes">>();
  ((subsRes.data || []) as Pick<SuscripcionRow, "id" | "planes">[]).forEach((s) => subsMap.set(s.id, s));

  const rows = pagosList.map((pago) => {
    const profile = profilesMap.get(pago.user_id);
    const sub = pago.suscripcion_id ? subsMap.get(pago.suscripcion_id) : undefined;
    const planName = resolvePlan(sub?.planes ?? null)?.nombre_plan || "Plan Estudio";

    const rut = profile?.rut || "No registrado";
    const nombres = profile?.name || "Usuario no identificado";
    const apellidos = profile?.last_name || "";
    const correo = profile?.correo || "Sin correo";
    const phone = profile?.phone || "No registrado";

    const fechaPago = formatDateCL(pago.fecha_pago || pago.created_at, true);
    const montoClp = toClpInteger(pago.monto);
    const metodo = formatMetodoPago(pago.metodo_pago, "Desconocido");

    const estado = pago.estado
      ? (pago.estado.charAt(0).toUpperCase() + pago.estado.slice(1))
      : "Pendiente";

    const tbk = parseComprobanteInfo(pago.comprobante_url, pago.metodo_pago);

    return [
      pago.id,
      fechaPago,
      rut,
      nombres,
      apellidos,
      correo,
      phone,
      planName,
      montoClp,
      metodo,
      estado,
      tbk.authCode,
      tbk.buyOrder,
      tbk.paymentType,
      tbk.voucherRef
    ];
  });

  downloadCsv(`Historial_Transacciones_Pagos_${fecha}.csv`, HISTORIAL_PAGOS_HEADERS, rows);

  return rows.length;
}

export interface ReporteMensualAcademia {
  mes: string | null;
  ingresos: number;
  pagos_aprobados: number;
  ticket_promedio: number;
  pagos_webpay: number;
  pagos_transferencia: number;
}

/**
 * Consulta el resumen financiero mensual agrupado por mes
 */
export async function consultarReporteMensual(supabase: SupabaseClient): Promise<ReporteMensualAcademia[]> {
  try {
    const { data: pagos } = await supabase
      .from("user_pagos")
      .select("monto, metodo_pago, estado, fecha_pago, created_at")
      .eq("estado", "aprobado");

    if (pagos && pagos.length > 0) {
      const mesesMap: Record<string, { ingresos: number; count: number; webpay: number; transferencia: number }> = {};

      pagos.forEach((p) => {
        const fechaStr = p.fecha_pago || p.created_at;
        if (!fechaStr) return;
        const d = new Date(fechaStr);
        const mesKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

        if (!mesesMap[mesKey]) {
          mesesMap[mesKey] = { ingresos: 0, count: 0, webpay: 0, transferencia: 0 };
        }

        const monto = Number(p.monto) || 0;
        mesesMap[mesKey].ingresos += monto;
        mesesMap[mesKey].count++;

        if (isWebpayMethod(p.metodo_pago)) {
          mesesMap[mesKey].webpay++;
        } else {
          mesesMap[mesKey].transferencia++;
        }
      });

      return Object.entries(mesesMap)
        .sort(([mesA], [mesB]) => mesB.localeCompare(mesA))
        .map(([mes, info]) => ({
          mes,
          ingresos: info.ingresos,
          pagos_aprobados: info.count,
          ticket_promedio: info.count > 0 ? Math.round(info.ingresos / info.count) : 0,
          pagos_webpay: info.webpay,
          pagos_transferencia: info.transferencia
        }));
    }
  } catch (err) {
    console.warn("Error calculando reporte financiero mensual:", err);
  }

  return [];
}

/**
 * Exporta el reporte financiero mensual a Excel
 */
export async function exportFinanzasToExcel(supabase: SupabaseClient): Promise<number> {
  const meses = await consultarReporteMensual(supabase);
  const fecha = new Date().toISOString().slice(0, 10);

  downloadCsv(
    `Reporte_Finanzas_Mensuales_${fecha}.csv`,
    [
      "Período (Año-Mes)",
      "Ingresos Totales Aprobados (CLP)",
      "Transacciones Aprobadas",
      "Ticket Promedio (CLP)",
      "Transacciones Webpay Plus",
      "Transacciones Transferencia"
    ],
    meses.map((m) => [
      m.mes ?? "Sin fecha",
      toClpInteger(m.ingresos),
      m.pagos_aprobados,
      toClpInteger(m.ticket_promedio),
      m.pagos_webpay,
      m.pagos_transferencia
    ])
  );

  return meses.length;
}

interface ProfesorClaseRelation {
  name?: string | null;
  last_name?: string | null;
  correo?: string | null;
}

interface AlumnoClaseRelation {
  name?: string | null;
  last_name?: string | null;
  rut?: string | null;
}

interface ClaseRegistradaRow {
  id_clase: number;
  nombre_clase?: string | null;
  fecha_hora_inicio?: string | null;
  fecha_hora_fin?: string | null;
  sala?: string | null;
  cupo_maximo?: number | null;
  cupos_inscritos?: number | null;
  estado_clase?: string | null;
  descripcion?: string | null;
  profiles?: ProfesorClaseRelation | ProfesorClaseRelation[] | null;
}

interface ReservaPorClaseRow {
  id_reserva: number;
  id_clase: number;
  estado_reserva?: string | null;
  profiles?: AlumnoClaseRelation | AlumnoClaseRelation[] | null;
}

const CLASES_REGISTRADAS_HEADERS = [
  "ID Clase",
  "Disciplina / Clase",
  "Día",
  "Fecha",
  "Hora Inicio",
  "Hora Término",
  "Duración (min)",
  "Sala",
  "Profesor",
  "Estado Clase",
  "Cupos Inscritos",
  "Cupo Máximo",
  "Cupos Disponibles",
  "Presentes",
  "Alumnos Inscritos",
  "Reservas Canceladas",
  "Observación"
];

function formatCapitalized(text: string | null | undefined, fallback: string): string {
  if (!text) return fallback;
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/_/g, " ");
}

function formatClaseHorario(clase: {
  fecha_hora_inicio?: string | null;
  fecha_hora_fin?: string | null;
  profiles?: ProfesorClaseRelation | ProfesorClaseRelation[] | null;
}) {
  const startDate = clase.fecha_hora_inicio ? new Date(clase.fecha_hora_inicio) : null;
  const endDate = clase.fecha_hora_fin ? new Date(clase.fecha_hora_fin) : null;

  const validStart = startDate && !Number.isNaN(startDate.getTime()) ? startDate : null;
  const validEnd = endDate && !Number.isNaN(endDate.getTime()) ? endDate : null;

  const diaSemana = validStart
    ? formatCapitalized(validStart.toLocaleDateString("es-CL", { weekday: "long" }), "-")
    : "-";
  const fechaClase = validStart
    ? validStart.toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit", year: "numeric" })
    : "-";
  const horaInicio = validStart
    ? `${String(validStart.getHours()).padStart(2, "0")}:${String(validStart.getMinutes()).padStart(2, "0")}`
    : "-";
  const horaFin = validEnd
    ? `${String(validEnd.getHours()).padStart(2, "0")}:${String(validEnd.getMinutes()).padStart(2, "0")}`
    : "-";
  const duracionMin = validStart && validEnd
    ? Math.max(0, Math.round((validEnd.getTime() - validStart.getTime()) / 60000))
    : 0;

  const profRel = Array.isArray(clase.profiles) ? (clase.profiles[0] ?? null) : (clase.profiles ?? null);
  const profesor = profRel ? identidadDocente(profRel).nombre : "Sin profesor";

  return { diaSemana, fechaClase, horaInicio, horaFin, duracionMin, profesor };
}

/**
 * Exporta el detalle de cada clase registrada en el sistema (una fila por clase con horario, profesor, cupos y alumnos inscritos)
 */
export async function exportClasesRegistradasToExcel(supabase: SupabaseClient): Promise<number> {
  const fecha = new Date().toISOString().slice(0, 10);

  const { data: clasesData, error: clasesErr } = await supabase
    .from("clase")
    .select(`
      id_clase,
      nombre_clase,
      fecha_hora_inicio,
      fecha_hora_fin,
      sala,
      cupo_maximo,
      cupos_inscritos,
      estado_clase,
      descripcion,
      profiles:id_profesor (name, last_name, correo)
    `)
    .order("fecha_hora_inicio", { ascending: false });

  if (clasesErr) throw clasesErr;

  const clasesList = (clasesData || []) as ClaseRegistradaRow[];
  if (clasesList.length === 0) {
    downloadCsv(`Clases_Registradas_${fecha}.csv`, CLASES_REGISTRADAS_HEADERS, []);
    return 0;
  }

  const claseIds = clasesList.map((c) => c.id_clase);

  const { data: reservasData, error: reservasErr } = await supabase
    .from("reserva")
    .select(`
      id_reserva,
      id_clase,
      estado_reserva,
      profiles:id_usuario (name, last_name, rut)
    `)
    .in("id_clase", claseIds);

  if (reservasErr) throw reservasErr;

  const reservasByClase = new Map<number, ReservaPorClaseRow[]>();
  ((reservasData || []) as ReservaPorClaseRow[]).forEach((r) => {
    if (!reservasByClase.has(r.id_clase)) {
      reservasByClase.set(r.id_clase, []);
    }
    reservasByClase.get(r.id_clase)!.push(r);
  });

  const rows: (string | number | null | undefined)[][] = clasesList.map((clase) => {
    const { diaSemana, fechaClase, horaInicio, horaFin, duracionMin, profesor } = formatClaseHorario(clase);

    const reservasClase = reservasByClase.get(clase.id_clase) || [];
    const reservasActivas = reservasClase.filter((r) => r.estado_reserva !== "cancelada");
    const reservasCanceladas = reservasClase.filter((r) => r.estado_reserva === "cancelada").length;
    const presentesCount = reservasActivas.filter((r) => r.estado_reserva === "presente").length;

    const cupoMaximo = clase.cupo_maximo ?? 8;
    const cuposInscritos = reservasActivas.length > 0 ? reservasActivas.length : (clase.cupos_inscritos ?? 0);
    const cuposDisponibles = Math.max(0, cupoMaximo - cuposInscritos);

    const alumnosTexto = reservasActivas.length > 0
      ? reservasActivas
          .map((r) => {
            const alumnoRel = Array.isArray(r.profiles) ? (r.profiles[0] ?? null) : (r.profiles ?? null);
            const nombreCompleto = [alumnoRel?.name, alumnoRel?.last_name].filter(Boolean).join(" ").trim() || `Reserva #${r.id_reserva}`;
            const estadoRes = formatCapitalized(r.estado_reserva, "Confirmada");
            return `${nombreCompleto} (${estadoRes})`;
          })
          .join(", ")
      : "Sin alumnos inscritos";

    return [
      clase.id_clase,
      clase.nombre_clase || "Clase sin nombre",
      diaSemana,
      fechaClase,
      horaInicio,
      horaFin,
      duracionMin,
      clase.sala || "Sala Principal",
      profesor,
      formatCapitalized(clase.estado_clase, "Programada"),
      cuposInscritos,
      cupoMaximo,
      cuposDisponibles,
      presentesCount,
      alumnosTexto,
      reservasCanceladas,
      clase.descripcion || ""
    ];
  });

  downloadCsv(`Clases_Registradas_${fecha}.csv`, CLASES_REGISTRADAS_HEADERS, rows);
  return rows.length;
}

interface ReservaHorarioAlumnoRow {
  id_reserva: number;
  id_usuario?: string | null;
  estado_reserva?: string | null;
  fecha_operacion?: string | null;
  clase?: ClaseRegistradaRow | ClaseRegistradaRow[] | null;
}

const HORARIOS_ALUMNOS_HEADERS = [
  "RUT",
  "Nombres",
  "Apellidos",
  "Correo Electrónico",
  "Teléfono",
  "Disciplina / Clase",
  "Día",
  "Fecha Clase",
  "Hora Inicio",
  "Hora Término",
  "Duración (min)",
  "Sala",
  "Profesor",
  "Estado Clase",
  "Estado Reserva",
  "Fecha de Reserva"
];

/**
 * Exporta los horarios y clases agendadas por cada alumno a Excel
 */
export async function exportHorariosAlumnosToExcel(supabase: SupabaseClient): Promise<number> {
  const fecha = new Date().toISOString().slice(0, 10);

  const { data: alumnos, error: alumnosErr } = await supabase
    .from("profiles")
    .select("*")
    .eq("role", "alumno")
    .order("name", { ascending: true })
    .order("last_name", { ascending: true });

  if (alumnosErr) throw alumnosErr;

  const alumnosList = (alumnos || []) as ProfileResumen[];
  if (alumnosList.length === 0) {
    downloadCsv(`Horarios_Alumnos_${fecha}.csv`, HORARIOS_ALUMNOS_HEADERS, []);
    return 0;
  }

  const userIds = alumnosList.map((a) => a.id);

  const { data: reservasData, error: reservasErr } = await supabase
    .from("reserva")
    .select(`
      id_reserva,
      id_usuario,
      estado_reserva,
      fecha_operacion,
      clase (
        id_clase,
        nombre_clase,
        fecha_hora_inicio,
        fecha_hora_fin,
        sala,
        estado_clase,
        profiles:id_profesor (name, last_name, correo)
      )
    `)
    .in("id_usuario", userIds)
    .order("fecha_operacion", { ascending: false });

  if (reservasErr) throw reservasErr;

  const reservasByAlumno = new Map<string, { reserva: ReservaHorarioAlumnoRow; clase: ClaseRegistradaRow }[]>();

  ((reservasData || []) as ReservaHorarioAlumnoRow[]).forEach((res) => {
    if (!res.id_usuario) return;
    const claseObj = Array.isArray(res.clase) ? (res.clase[0] ?? null) : (res.clase ?? null);
    if (!claseObj) return;
    if (!reservasByAlumno.has(res.id_usuario)) {
      reservasByAlumno.set(res.id_usuario, []);
    }
    reservasByAlumno.get(res.id_usuario)!.push({ reserva: res, clase: claseObj });
  });

  const rows: (string | number | null | undefined)[][] = [];

  alumnosList.forEach((alumno) => {
    const rut = alumno.rut || "No registrado";
    const nombres = alumno.name || "Sin nombre";
    const apellidos = alumno.last_name || "";
    const correo = alumno.correo || "Sin correo";
    const telefono = alumno.phone || "No registrado";

    const clasesAlumno = reservasByAlumno.get(alumno.id) || [];

    if (clasesAlumno.length === 0) {
      rows.push([
        rut,
        nombres,
        apellidos,
        correo,
        telefono,
        "Sin clases agendadas",
        "-",
        "-",
        "-",
        "-",
        0,
        "-",
        "-",
        "-",
        "Sin reservas",
        "-"
      ]);
      return;
    }

    clasesAlumno.sort((a, b) => {
      const timeA = a.clase.fecha_hora_inicio ? Date.parse(a.clase.fecha_hora_inicio) : 0;
      const timeB = b.clase.fecha_hora_inicio ? Date.parse(b.clase.fecha_hora_inicio) : 0;
      return timeB - timeA;
    });

    clasesAlumno.forEach(({ reserva, clase }) => {
      const { diaSemana, fechaClase, horaInicio, horaFin, duracionMin, profesor } = formatClaseHorario(clase);

      rows.push([
        rut,
        nombres,
        apellidos,
        correo,
        telefono,
        clase.nombre_clase || "Clase sin nombre",
        diaSemana,
        fechaClase,
        horaInicio,
        horaFin,
        duracionMin,
        clase.sala || "Sala Principal",
        profesor,
        formatCapitalized(clase.estado_clase, "Programada"),
        formatCapitalized(reserva.estado_reserva, "Confirmada"),
        formatDateCL(reserva.fecha_operacion, true)
      ]);
    });
  });

  downloadCsv(`Horarios_Alumnos_${fecha}.csv`, HORARIOS_ALUMNOS_HEADERS, rows);
  return rows.length;
}
