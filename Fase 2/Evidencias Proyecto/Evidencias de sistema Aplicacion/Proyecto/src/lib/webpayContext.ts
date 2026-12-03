import { createHmac, timingSafeEqual } from "crypto";

export interface WebpaySignedContext {
  userId: string;
  planId: string;
  buyOrder: string;
  exp: number;
}

const DEFAULT_CONTEXT_SECRET =
  "579B532A7440BB0C9079DED94D31EA1615BACEB56610332264630D42D0A36B1C";

function getContextSecret(): string {
  return (
    process.env.WEBPAY_CONTEXT_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.WEBPAY_API_KEY_SECRET ||
    DEFAULT_CONTEXT_SECRET
  );
}

function packUuid(value: string): string {
  const hex = value.replace(/-/g, "");
  if (/^[0-9a-fA-F]{32}$/.test(hex)) {
    return Buffer.from(hex, "hex").toString("base64url");
  }
  return `s:${Buffer.from(value, "utf8").toString("base64url")}`;
}

function unpackUuid(packed: string): string {
  if (packed.startsWith("s:")) {
    return Buffer.from(packed.slice(2), "base64url").toString("utf8");
  }
  const hex = Buffer.from(packed, "base64url").toString("hex");
  if (hex.length !== 32) {
    throw new Error("Identificador empaquetado inválido");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function signPayload(payload: string): string {
  return createHmac("sha256", getContextSecret())
    .update(payload)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

/**
 * Firma de forma compacta el contexto de compra para pasarlo en return_url
 * sin registrar nada en base de datos hasta que Webpay apruebe el pago.
 */
export function signWebpayContext(params: {
  userId: string;
  planId: string;
  buyOrder: string;
  ttlMinutes?: number;
}): string {
  const expSec = Math.floor(Date.now() / 1000) + (params.ttlMinutes ?? 60) * 60;
  const payload = [
    packUuid(params.userId),
    packUuid(String(params.planId)),
    Buffer.from(params.buyOrder, "utf8").toString("base64url"),
    expSec.toString(36),
  ].join(".");
  const sig = signPayload(payload);
  return `${payload}.${sig}`;
}

export function verifyWebpayContext(token: string | null | undefined): WebpaySignedContext | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 5) return null;

  const [uPacked, pPacked, oPacked, expStr, sig] = parts;
  const payload = `${uPacked}.${pPacked}.${oPacked}.${expStr}`;
  const expectedSig = signPayload(payload);

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const exp = parseInt(expStr, 36);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return null;
  }

  try {
    return {
      userId: unpackUuid(uPacked),
      planId: unpackUuid(pPacked),
      buyOrder: Buffer.from(oPacked, "base64url").toString("utf8"),
      exp,
    };
  } catch {
    return null;
  }
}
