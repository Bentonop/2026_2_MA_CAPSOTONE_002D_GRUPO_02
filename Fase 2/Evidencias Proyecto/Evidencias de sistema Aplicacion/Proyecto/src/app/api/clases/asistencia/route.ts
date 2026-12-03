import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, mapRpcErrorResponse } from "@/lib/supabaseServerAuth";

/**
 * Endpoint para corrección posterior de asistencia por parte del docente o admin (RF04).
 * Permite alternar entre 'presente' y 'ausente' incluso cuando la clase ya finalizó.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const classId = Number(body?.classId ?? body?.id_clase);
    const reservaId = Number(body?.reservaId ?? body?.id_reserva);
    const nuevoEstado = typeof body?.estado === "string" ? body.estado.trim().toLowerCase() : "";

    if (!Number.isInteger(classId) || classId <= 0 || !Number.isInteger(reservaId) || reservaId <= 0) {
      return NextResponse.json(
        { ok: false, codigo: "DATOS_INVALIDOS", mensaje: "Debe indicar classId y reservaId válidos." },
        { status: 400 }
      );
    }

    if (nuevoEstado !== "presente" && nuevoEstado !== "ausente") {
      return NextResponse.json(
        { ok: false, codigo: "ESTADO_INVALIDO", mensaje: "El estado debe ser 'presente' o 'ausente'." },
        { status: 400 }
      );
    }

    const { context, errorResponse } = await authenticateRequest(req);
    if (errorResponse || !context) return errorResponse!;

    const { data, error } = await context.dbClient.rpc("corregir_asistencia_docente", {
      p_clase_id: classId,
      p_reserva_id: reservaId,
      p_nuevo_estado: nuevoEstado,
    });

    if (error) return mapRpcErrorResponse(error);

    return NextResponse.json(data);
  } catch (err: unknown) {
    const mensaje = err instanceof Error ? err.message : "Error al corregir la asistencia.";
    return NextResponse.json({ ok: false, codigo: "BAD_REQUEST", mensaje }, { status: 400 });
  }
}
