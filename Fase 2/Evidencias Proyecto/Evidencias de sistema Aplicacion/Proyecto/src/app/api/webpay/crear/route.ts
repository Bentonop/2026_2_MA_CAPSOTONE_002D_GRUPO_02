import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createWebpayTransaction } from "@/lib/webpay";
import { signWebpayContext } from "@/lib/webpayContext";
import { calcularVigenciaPlan } from "@/lib/vigenciaPlan";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { planId, returnUrl: customReturnUrl } = body;

    if (!planId) {
      return NextResponse.json(
        { ok: false, mensaje: "Debe especificar un planId válido." },
        { status: 400 }
      );
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      return NextResponse.json(
        { ok: false, mensaje: "Configuración de Supabase no disponible." },
        { status: 500 }
      );
    }

    // Identificar el usuario
    let userId = body.userId;
    const authHeader = req.headers.get("authorization");

    if (!userId && authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      const authClient = createClient(supabaseUrl, supabaseAnonKey);
      const { data: userData } = await authClient.auth.getUser(token);
      if (userData?.user?.id) {
        userId = userData.user.id;
      }
    }

    if (!userId) {
      return NextResponse.json(
        { ok: false, mensaje: "Debe iniciar sesión para realizar la compra." },
        { status: 401 }
      );
    }

    // Cliente con service role o anon para operaciones
    const dbClient = createClient(
      supabaseUrl,
      serviceRoleKey || supabaseAnonKey,
      { auth: { persistSession: false, autoRefreshToken: false } }
    );

    // 1. Obtener datos del plan
    const { data: plan, error: planError } = await dbClient
      .from("planes")
      .select("*")
      .eq("id_plan", planId)
      .single();

    if (planError || !plan) {
      return NextResponse.json(
        { ok: false, mensaje: "El plan seleccionado no existe o no está disponible." },
        { status: 404 }
      );
    }

    // 1b. Evitar que el usuario vuelva a comprar el mismo plan si ya lo tiene activo
    const { data: activeSubs } = await dbClient
      .from("user_suscripciones")
      .select("id, estado, fecha_inicio, fecha_fin")
      .eq("user_id", userId)
      .eq("plan_id", planId)
      .eq("estado", "activa");

    const nowMs = Date.now();
    const alreadyActive = (activeSubs || []).some((sub) => {
      const vigencia = calcularVigenciaPlan(
        sub.estado,
        sub.fecha_inicio,
        sub.fecha_fin,
        plan.duracion_dias,
        nowMs
      );
      return vigencia.estado === "activa";
    });

    if (alreadyActive) {
      return NextResponse.json(
        { ok: false, mensaje: "Ya tienes este plan activo." },
        { status: 400 }
      );
    }

    // 2. Parámetros de Transbank Webpay
    // buy_order debe tener máximo 26 caracteres
    const timestamp = Date.now().toString().slice(-8);
    const rand = Math.floor(Math.random() * 900 + 100);
    const buyOrder = `OC-${timestamp}-${rand}`;
    
    // session_id debe tener máximo 61 caracteres
    const sessionId = `SES-${userId.slice(0, 8)}-${timestamp}`;

    // Obtener la URL de retorno dinámica con contexto firmado (no se guarda nada en BD hasta aprobación)
    const origin = req.headers.get("origin") || req.nextUrl.origin || "http://localhost:3000";
    const baseReturnUrl = customReturnUrl || `${origin}/api/webpay/retorno`;
    const returnUrlObj = new URL(baseReturnUrl, origin);
    returnUrlObj.searchParams.set(
      "ctx",
      signWebpayContext({
        userId,
        planId: String(plan.id_plan),
        buyOrder,
      })
    );
    const returnUrl = returnUrlObj.toString();

    // 3. Iniciar transacción en Webpay Plus (sin crear registros pendientes en BD)
    const webpayRes = await createWebpayTransaction({
      buyOrder,
      sessionId,
      amount: Number(plan.precio),
      returnUrl,
    });

    return NextResponse.json({
      ok: true,
      token: webpayRes.token,
      url: webpayRes.url,
      buyOrder,
      isSimulated: webpayRes.isSimulated || false,
    });
  } catch (error: unknown) {
    console.error("Error en /api/webpay/crear:", error);
    const mensaje = error instanceof Error ? error.message : "Error interno al iniciar Webpay.";
    return NextResponse.json(
      { ok: false, mensaje },
      { status: 500 }
    );
  }
}
