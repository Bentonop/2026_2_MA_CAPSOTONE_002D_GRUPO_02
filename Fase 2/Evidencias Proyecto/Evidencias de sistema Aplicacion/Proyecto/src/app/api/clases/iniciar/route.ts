import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, mapRpcErrorResponse } from "@/lib/supabaseServerAuth";

/**
 * Endpoint para iniciar manualmente una clase ('programada' -> 'en_curso').
 * Si ya superó los 5 minutos posteriores a su horario de término, la RPC la cierra automáticamente.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const classId = Number(body?.classId ?? body?.id_clase);

    if (!Number.isInteger(classId) || classId <= 0) {
      return NextResponse.json(
        { ok: false, codigo: "CLASE_INVALIDA", mensaje: "Debe indicar un classId numérico válido." },
        { status: 400 }
      );
    }

    const { context, errorResponse } = await authenticateRequest(req);
    if (errorResponse || !context) return errorResponse!;

    const { data, error } = await context.dbClient.rpc("iniciar_clase_docente", {
      p_clase_id: classId,
    });

    if (error) return mapRpcErrorResponse(error);

    if (!data?.ok) {
      return NextResponse.json(data, { status: 409 });
    }

    return NextResponse.json(data);
  } catch (err: unknown) {
    const mensaje = err instanceof Error ? err.message : "Error al iniciar la clase.";
    return NextResponse.json({ ok: false, codigo: "BAD_REQUEST", mensaje }, { status: 400 });
  }
}
