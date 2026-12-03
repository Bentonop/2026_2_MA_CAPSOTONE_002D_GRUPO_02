import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

/**
 * Endpoint transaccional para cancelar una reserva de clase.
 * - >= 2 horas antes del inicio: cancela la reserva, libera el cupo y reembolsa 1 crédito.
 * - < 2 horas antes del inicio: cancela la reserva y libera el cupo, pero NO reembolsa el crédito.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const idReserva = Number(body?.idReserva ?? body?.id_reserva);

    if (!Number.isInteger(idReserva) || idReserva <= 0) {
      return NextResponse.json(
        { ok: false, codigo: "RESERVA_INVALIDA", mensaje: "Debe indicar un idReserva válido." },
        { status: 400 }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      return NextResponse.json(
        { ok: false, codigo: "CONFIG_ERROR", mensaje: "Variables de Supabase no configuradas." },
        { status: 500 }
      );
    }

    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json(
        { ok: false, codigo: "NO_AUTORIZADO", mensaje: "Falta token Authorization Bearer." },
        { status: 401 }
      );
    }

    const token = authHeader.slice(7).trim();
    const authClient = createClient(supabaseUrl, supabaseAnonKey);
    const { data: userData, error: authError } = await authClient.auth.getUser(token);

    if (authError || !userData?.user?.id) {
      return NextResponse.json(
        { ok: false, codigo: "NO_AUTORIZADO", mensaje: "Token de sesión inválido o expirado." },
        { status: 401 }
      );
    }

    const userId = userData.user.id;
    const dbClient = createClient(
      supabaseUrl,
      serviceRoleKey || supabaseAnonKey,
      serviceRoleKey
        ? { auth: { persistSession: false, autoRefreshToken: false } }
        : {
            global: { headers: { Authorization: authHeader } },
            auth: { persistSession: false, autoRefreshToken: false },
          }
    );

    // 1. Obtener la reserva del usuario
    const { data: reserva, error: reservaErr } = await dbClient
      .from("reserva")
      .select("id_reserva, id_usuario, id_clase, estado_reserva")
      .eq("id_reserva", idReserva)
      .eq("id_usuario", userId)
      .maybeSingle();

    if (reservaErr) {
      return NextResponse.json(
        { ok: false, codigo: "DB_ERROR", mensaje: reservaErr.message },
        { status: 500 }
      );
    }

    if (!reserva) {
      return NextResponse.json(
        { ok: false, codigo: "RESERVA_NO_EXISTE", mensaje: "La reserva no existe o no pertenece a tu cuenta." },
        { status: 404 }
      );
    }

    if (reserva.estado_reserva === "cancelada") {
      return NextResponse.json(
        { ok: false, codigo: "YA_CANCELADA", mensaje: "Esta reserva ya fue cancelada." },
        { status: 409 }
      );
    }

    if (reserva.estado_reserva === "presente") {
      return NextResponse.json(
        { ok: false, codigo: "ASISTENCIA_REGISTRADA", mensaje: "No es posible cancelar una clase con asistencia ya registrada." },
        { status: 409 }
      );
    }

    // 2. Consultar horario de la clase
    const { data: clase, error: claseErr } = await dbClient
      .from("clase")
      .select("id_clase, fecha_hora_inicio, cupos_inscritos")
      .eq("id_clase", reserva.id_clase)
      .maybeSingle();

    if (claseErr || !clase) {
      return NextResponse.json(
        { ok: false, codigo: "CLASE_NO_EXISTE", mensaje: "No se encontró la clase asociada a la reserva." },
        { status: 404 }
      );
    }

    const inicioMs = Date.parse(clase.fecha_hora_inicio);
    const ahoraMs = Date.now();
    if (!Number.isFinite(inicioMs) || inicioMs <= ahoraMs) {
      return NextResponse.json(
        { ok: false, codigo: "CLASE_INICIADA", mensaje: "La clase ya comenzó o finalizó, no es posible cancelarla." },
        { status: 400 }
      );
    }

    const hoursDifference = (inicioMs - ahoraMs) / 3_600_000;
    const conReembolso = hoursDifference >= 2;

    // 3. Marcar la reserva como cancelada de forma condicional
    const { data: updatedReserva, error: cancelErr } = await dbClient
      .from("reserva")
      .update({ estado_reserva: "cancelada" })
      .eq("id_reserva", idReserva)
      .eq("id_usuario", userId)
      .eq("estado_reserva", "confirmada")
      .select("id_reserva")
      .maybeSingle();

    if (cancelErr) {
      return NextResponse.json(
        { ok: false, codigo: "ERROR_CANCELAR", mensaje: cancelErr.message },
        { status: 500 }
      );
    }

    if (!updatedReserva) {
      return NextResponse.json(
        { ok: false, codigo: "RESERVA_MODIFICADA", mensaje: "La reserva ya fue modificada o cancelada." },
        { status: 409 }
      );
    }

    // 4. Recalcular y liberar el cupo en la clase
    const { count: inscritosActivos } = await dbClient
      .from("reserva")
      .select("id_reserva", { count: "exact", head: true })
      .eq("id_clase", clase.id_clase)
      .in("estado_reserva", ["confirmada", "presente"]);

    const nuevosCupos =
      typeof inscritosActivos === "number"
        ? inscritosActivos
        : Math.max(0, (clase.cupos_inscritos || 1) - 1);

    await dbClient
      .from("clase")
      .update({ cupos_inscritos: nuevosCupos })
      .eq("id_clase", clase.id_clase);

    // 5. Reembolsar 1 crédito únicamente si canceló con >= 2 horas de anticipación
    let reembolsado = false;
    if (conReembolso) {
      const nowIso = new Date().toISOString();
      const { data: sub } = await dbClient
        .from("user_suscripciones")
        .select("id, creditos_restantes")
        .eq("user_id", userId)
        .eq("estado", "activa")
        .or(`fecha_fin.is.null,fecha_fin.gt.${nowIso}`)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (sub) {
        const { error: subUpdateErr } = await dbClient
          .from("user_suscripciones")
          .update({
            creditos_restantes: (sub.creditos_restantes || 0) + 1,
            updated_at: nowIso,
          })
          .eq("id", sub.id);

        if (!subUpdateErr) {
          reembolsado = true;
        }
      }
    }

    return NextResponse.json({
      ok: true,
      reembolsado,
      cupos_inscritos: nuevosCupos,
      horas_anticipacion: Number(hoursDifference.toFixed(2)),
    });
  } catch (err: unknown) {
    const mensaje = err instanceof Error ? err.message : "Error al cancelar la reserva.";
    return NextResponse.json(
      { ok: false, codigo: "BAD_REQUEST", mensaje },
      { status: 400 }
    );
  }
}
