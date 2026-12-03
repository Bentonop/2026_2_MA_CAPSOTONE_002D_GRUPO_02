import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface AuthenticatedServerContext {
  userId: string;
  dbClient: SupabaseClient;
}

/**
 * Autentica un request Next.js mediante Bearer JWT de Supabase Auth y devuelve
 * un cliente Supabase configurado con el contexto del usuario autenticado.
 */
export async function authenticateRequest(
  req: NextRequest
): Promise<{ context?: AuthenticatedServerContext; errorResponse?: NextResponse }> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return {
      errorResponse: NextResponse.json(
        { ok: false, codigo: "CONFIG_ERROR", mensaje: "Variables de Supabase no configuradas." },
        { status: 500 }
      ),
    };
  }

  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return {
      errorResponse: NextResponse.json(
        { ok: false, codigo: "NO_AUTORIZADO", mensaje: "Falta token Authorization Bearer." },
        { status: 401 }
      ),
    };
  }

  const token = authHeader.slice(7).trim();
  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authError } = await authClient.auth.getUser(token);

  if (authError || !userData?.user?.id) {
    return {
      errorResponse: NextResponse.json(
        { ok: false, codigo: "NO_AUTORIZADO", mensaje: "Token de sesión inválido o expirado." },
        { status: 401 }
      ),
    };
  }

  const dbClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return {
    context: {
      userId: userData.user.id,
      dbClient,
    },
  };
}

export function mapRpcErrorResponse(error: { code?: string; message?: string }) {
  if (error.code === "PGRST202") {
    return NextResponse.json(
      {
        ok: false,
        codigo: "SQL_PENDIENTE",
        mensaje: "Falta ejecutar database_scripts/ciclo_vida_clases.sql en Supabase.",
      },
      { status: 500 }
    );
  }
  const status = error.code === "42501" ? 403 : 400;
  return NextResponse.json(
    { ok: false, codigo: error.code || "RPC_ERROR", mensaje: error.message || "Error al procesar la operación." },
    { status }
  );
}
