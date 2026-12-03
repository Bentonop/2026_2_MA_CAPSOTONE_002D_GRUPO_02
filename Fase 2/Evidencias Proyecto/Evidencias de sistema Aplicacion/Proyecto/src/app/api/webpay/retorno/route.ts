import { NextRequest, NextResponse } from "next/server";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { commitWebpayTransaction, isWebpayMethod } from "@/lib/webpay";
import { verifyWebpayContext } from "@/lib/webpayContext";

async function cleanupLegacyPendingWebpay(
  dbClient: SupabaseClient | null,
  tokenToSearch: string | null | undefined
) {
  if (!dbClient || !tokenToSearch) return;
  const { data: pagoPendiente } = await dbClient
    .from("user_pagos")
    .select("id, suscripcion_id, estado, metodo_pago")
    .ilike("comprobante_url", `%${tokenToSearch}%`)
    .maybeSingle();

  if (!pagoPendiente) return;
  if (pagoPendiente.estado !== "pendiente" || !isWebpayMethod(pagoPendiente.metodo_pago)) return;

  await dbClient.from("user_pagos").delete().eq("id", pagoPendiente.id);
  if (pagoPendiente.suscripcion_id) {
    await dbClient
      .from("user_suscripciones")
      .delete()
      .eq("id", pagoPendiente.suscripcion_id)
      .eq("estado", "pendiente");
  }
}

async function handleWebpayReturn(req: NextRequest) {
  const origin = req.headers.get("origin") || req.nextUrl.origin || "http://localhost:3000";
  const requestUrl = new URL(req.url);
  const signedCtx = verifyWebpayContext(requestUrl.searchParams.get("ctx"));

  let tokenWs: string | null = null;
  let tbkToken: string | null = null;
  let tbkOrdenCompra: string | null = null;

  // Extraer parámetros según método GET o POST
  if (req.method === "POST") {
    try {
      const formData = await req.formData();
      tokenWs = formData.get("token_ws") as string;
      tbkToken = formData.get("TBK_TOKEN") as string;
      tbkOrdenCompra = formData.get("TBK_ORDEN_COMPRA") as string;
    } catch {
      const body = await req.json().catch(() => ({}));
      tokenWs = body.token_ws;
      tbkToken = body.TBK_TOKEN;
      tbkOrdenCompra = body.TBK_ORDEN_COMPRA;
    }
  }

  // Si no vinieron en el cuerpo, revisar query params
  if (!tokenWs && !tbkToken) {
    tokenWs = requestUrl.searchParams.get("token_ws");
    tbkToken = requestUrl.searchParams.get("TBK_TOKEN");
    tbkOrdenCompra = requestUrl.searchParams.get("TBK_ORDEN_COMPRA");
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseKey = serviceRoleKey || supabaseAnonKey;

  const dbClient =
    supabaseUrl && supabaseKey
      ? createClient(supabaseUrl, supabaseKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;

  // 1. CASO ANULACIÓN POR EL USUARIO (TBK_TOKEN) — no se registra nada en BD
  if (tbkToken || (!tokenWs && tbkOrdenCompra)) {
    console.log("Transacción Webpay anulada por el usuario");
    await cleanupLegacyPendingWebpay(dbClient, tbkToken || tbkOrdenCompra);
    return NextResponse.redirect(new URL("/alumno/tienda/retorno?status=anulado", origin));
  }

  // Si no hay token de ninguna forma
  if (!tokenWs) {
    return NextResponse.redirect(
      new URL("/alumno/tienda/retorno?status=error&mensaje=Falta+token+de+pago", origin)
    );
  }

  // 2. CASO NORMAL: CONFIRMAR CON TRANSBANK
  try {
    const customCardRaw = requestUrl.searchParams.get("card_num") || "";
    const customCardDigits = customCardRaw.replace(/\D/g, "").slice(-4);
    const customCardType = requestUrl.searchParams.get("card_type") || "";
    const simStatus = requestUrl.searchParams.get("sim_status") || "";

    const commitResult = await commitWebpayTransaction(tokenWs);

    // Si el usuario simuló un rechazo bancario expresamente
    if (simStatus === "rejected") {
      commitResult.response_code = -1;
      commitResult.status = "FAILED";
    }

    if (customCardDigits) {
      commitResult.card_detail = { card_number: customCardDigits };
    }
    if (customCardType) {
      commitResult.payment_type_code = customCardType;
    }

    const isApproved =
      commitResult.response_code === 0 && commitResult.status === "AUTHORIZED";

    // Si Webpay rechaza o no aprueba, NO registrar pago ni suscripción
    if (!isApproved) {
      await cleanupLegacyPendingWebpay(dbClient, tokenWs);
      const rejectUrl = new URL("/alumno/tienda/retorno", origin);
      rejectUrl.searchParams.set("status", "rechazado");
      rejectUrl.searchParams.set("code", String(commitResult.response_code));
      rejectUrl.searchParams.set("buy_order", signedCtx?.buyOrder || commitResult.buy_order);
      return NextResponse.redirect(rejectUrl);
    }

    if (!dbClient) {
      return NextResponse.redirect(
        new URL(
          `/alumno/tienda/retorno?status=exito&buy_order=${signedCtx?.buyOrder || commitResult.buy_order}&auth=${commitResult.authorization_code}&card=${commitResult.card_detail?.card_number || "6623"}&type=${commitResult.payment_type_code || "VD"}&amount=${commitResult.amount}`,
          origin
        )
      );
    }

    // Verificar si ya existe un pago registrado para este token (idempotencia o token legado)
    const { data: existingPago } = await dbClient
      .from("user_pagos")
      .select("id, user_id, suscripcion_id, monto, estado, comprobante_url")
      .ilike("comprobante_url", `%${tokenWs}%`)
      .maybeSingle();

    let planData: {
      id_plan: string;
      nombre_plan?: string | null;
      precio?: number | null;
      duracion_dias?: number | null;
      creditos_clases?: number | null;
      ventas?: number | null;
    } | null = null;

    const targetPlanId = signedCtx?.planId || null;

    if (existingPago?.suscripcion_id) {
      const { data: subRecord } = await dbClient
        .from("user_suscripciones")
        .select("id, plan_id, planes(id_plan, nombre_plan, precio, duracion_dias, creditos_clases, ventas)")
        .eq("id", existingPago.suscripcion_id)
        .maybeSingle();

      planData = Array.isArray(subRecord?.planes)
        ? (subRecord.planes[0] ?? null)
        : (subRecord?.planes ?? null);
    } else if (targetPlanId) {
      const { data: fetchedPlan } = await dbClient
        .from("planes")
        .select("id_plan, nombre_plan, precio, duracion_dias, creditos_clases, ventas")
        .eq("id_plan", targetPlanId)
        .maybeSingle();
      planData = fetchedPlan;
    }

    const duracionDias = planData?.duracion_dias || 30;
    const creditosClases = planData?.creditos_clases || 8;
    const nombrePlan = planData?.nombre_plan || "Plan Estudio";
    const effectiveBuyOrder = signedCtx?.buyOrder || commitResult.buy_order;
    const effectiveAmount =
      commitResult.amount > 0
        ? commitResult.amount
        : Number(existingPago?.monto || planData?.precio || 0);

    const now = new Date();
    const fechaFin = new Date(now.getTime() + duracionDias * 86_400_000);

    const voucherData = JSON.stringify({
      token: tokenWs,
      auth_code: commitResult.authorization_code,
      card_number: commitResult.card_detail?.card_number || "6623",
      payment_type: commitResult.payment_type_code || "VD",
      buy_order: effectiveBuyOrder,
      date: commitResult.transaction_date,
    });

    if (existingPago) {
      // Idempotencia: si ya estaba aprobado, no duplicar ni volver a sumar ventas
      if (existingPago.estado !== "aprobado") {
        if (existingPago.suscripcion_id) {
          await dbClient
            .from("user_suscripciones")
            .update({
              estado: "activa",
              fecha_inicio: now.toISOString(),
              fecha_fin: fechaFin.toISOString(),
              creditos_restantes: creditosClases,
            })
            .eq("id", existingPago.suscripcion_id);
        }

        await dbClient
          .from("user_pagos")
          .update({
            estado: "aprobado",
            monto: effectiveAmount,
            fecha_pago: commitResult.transaction_date || now.toISOString(),
            comprobante_url: voucherData,
          })
          .eq("id", existingPago.id);

        if (planData?.id_plan) {
          await dbClient
            .from("planes")
            .update({ ventas: (planData.ventas || 0) + 1 })
            .eq("id_plan", planData.id_plan);
        }
      }
    } else if (signedCtx && planData) {
      // Flujo principal: registrar suscripción activa y pago aprobado únicamente cuando Transbank aprueba
      const { data: newSub, error: subInsertErr } = await dbClient
        .from("user_suscripciones")
        .insert({
          user_id: signedCtx.userId,
          plan_id: planData.id_plan,
          estado: "activa",
          fecha_inicio: now.toISOString(),
          fecha_fin: fechaFin.toISOString(),
          creditos_restantes: creditosClases,
        })
        .select("id")
        .single();

      if (subInsertErr || !newSub) {
        console.error("Error al registrar suscripción aprobada por Webpay:", subInsertErr);
        return NextResponse.redirect(
          new URL("/alumno/tienda/retorno?status=error&mensaje=No+se+pudo+activar+el+plan", origin)
        );
      }

      const { error: pagoInsertErr } = await dbClient.from("user_pagos").insert({
        suscripcion_id: newSub.id,
        user_id: signedCtx.userId,
        monto: effectiveAmount,
        metodo_pago: "webpay",
        estado: "aprobado",
        fecha_pago: commitResult.transaction_date || now.toISOString(),
        comprobante_url: voucherData,
      });

      if (pagoInsertErr) {
        console.error("Error al registrar pago aprobado por Webpay:", pagoInsertErr);
      }

      await dbClient
        .from("planes")
        .update({ ventas: (planData.ventas || 0) + 1 })
        .eq("id_plan", planData.id_plan);
    } else {
      console.warn("Pago Webpay aprobado sin contexto de compra ni registro previo:", tokenWs);
    }

    const successUrl = new URL("/alumno/tienda/retorno", origin);
    successUrl.searchParams.set("status", "exito");
    successUrl.searchParams.set("buy_order", effectiveBuyOrder);
    successUrl.searchParams.set("auth", commitResult.authorization_code || "123456");
    successUrl.searchParams.set("card", commitResult.card_detail?.card_number || "6623");
    successUrl.searchParams.set("type", commitResult.payment_type_code || "VD");
    successUrl.searchParams.set("amount", String(effectiveAmount));
    successUrl.searchParams.set("plan", nombrePlan);
    successUrl.searchParams.set("creditos", String(creditosClases));
    successUrl.searchParams.set("dias", String(duracionDias));
    return NextResponse.redirect(successUrl);
  } catch (error: unknown) {
    console.error("Error en /api/webpay/retorno:", error);
    const msg =
      error instanceof Error
        ? error.message
        : "Error procesando confirmación con Webpay";
    return NextResponse.redirect(
      new URL(`/alumno/tienda/retorno?status=error&mensaje=${encodeURIComponent(msg)}`, origin)
    );
  }
}

export async function GET(req: NextRequest) {
  return handleWebpayReturn(req);
}

export async function POST(req: NextRequest) {
  return handleWebpayReturn(req);
}
