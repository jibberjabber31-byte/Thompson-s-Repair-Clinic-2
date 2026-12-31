// TRC2 Open Labor Project lookup
// Cloudflare Pages Function
// API key stays in Cloudflare: OLP_API_KEY

const PROJECT = "thompson-s-repair-clinic";
const OWNER_UID = "K36uqkFZKkO1vpvyS0S7kgzvuPK2";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function decode64(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

async function verifyOwner(request) {
  const authorization = request.headers.get("Authorization") || "";

  if (!authorization.startsWith("Bearer ")) {
    return false;
  }

  const token = authorization.slice(7);
  const parts = token.split(".");

  if (parts.length !== 3) return false;

  const header = JSON.parse(
    new TextDecoder().decode(decode64(parts[0]))
  );

  const payload = JSON.parse(
    new TextDecoder().decode(decode64(parts[1]))
  );

  if (header.alg !== "RS256" || !header.kid) return false;

  const now = Math.floor(Date.now() / 1000);

  if (
    payload.aud !== PROJECT ||
    payload.iss !== `https://securetoken.google.com/${PROJECT}` ||
    payload.sub !== OWNER_UID ||
    payload.user_id !== OWNER_UID ||
    !Number.isFinite(payload.exp) ||
    !Number.isFinite(payload.iat) ||
    !Number.isFinite(payload.auth_time) ||
    payload.exp <= now ||
    payload.iat > now ||
    payload.auth_time > now
  ) {
    return false;
  }

  const certResponse = await fetch(
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"
  );

  if (!certResponse.ok) return false;

  const certificates = await certResponse.json();
  const pem = certificates[header.kid];

  if (!pem) return false;

  const binary = atob(
    pem.replace(/-----BEGIN CERTIFICATE-----/g, "")
       .replace(/-----END CERTIFICATE-----/g, "")
       .replace(/\s/g, "")
  );

  const certificateBytes = Uint8Array.from(
    binary,
    c => c.charCodeAt(0)
  );

  // Import the public key from Google's X.509 certificate.
  // The certificate is converted to SPKI by extracting its
  // SubjectPublicKeyInfo DER sequence.
  function readTLV(bytes, offset) {
    const start = offset;
    const tag = bytes[offset++];
    let length = bytes[offset++];

    if (length & 0x80) {
      const count = length & 0x7f;
      length = 0;
      for (let i = 0; i < count; i++) {
        length = length * 256 + bytes[offset++];
      }
    }

    return { tag, start, content: offset, end: offset + length };
  }

  const root = readTLV(certificateBytes, 0);
  const tbs = readTLV(certificateBytes, root.content);

  let offset = tbs.content;
  let field = readTLV(certificateBytes, offset);

  // Optional certificate version.
  if (field.tag === 0xa0) {
    offset = field.end;
  }

  // Serial number, signature, issuer, validity, subject.
  for (let i = 0; i < 5; i++) {
    field = readTLV(certificateBytes, offset);
    offset = field.end;
  }

  const spki = readTLV(certificateBytes, offset);

  if (spki.tag !== 0x30) return false;

  const publicKey = await crypto.subtle.importKey(
    "spki",
    certificateBytes.slice(spki.start, spki.end),
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256"
    },
    false,
    ["verify"]
  );

  const signedData = new TextEncoder().encode(
    parts[0] + "." + parts[1]
  );

  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    decode64(parts[2]),
    signedData
  );
}

export async function onRequestPost({ request, env }) {
  try {
    if (!(await verifyOwner(request))) {
      return json({ error: "Owner authentication required." }, 401);
    }

    if (!env.OLP_API_KEY) {
      return json({ error: "Labor API secret not configured." }, 503);
    }

    const input = await request.json();

    const year = Number(input.year);
    const make = String(input.make || "").trim();
    const model = String(input.model || "").trim();
    const job = String(input.job || "").trim();

    if (
      !Number.isInteger(year) ||
      year < 1955 ||
      year > new Date().getFullYear() + 1 ||
      !make || !model || !job ||
      make.length > 60 ||
      model.length > 60 ||
      job.length > 100
    ) {
      return json({ error: "Valid vehicle and repair job required." }, 400);
    }

    const url = new URL(
      "https://openlaborproject.com/api/v1/labor-times"
    );

    url.searchParams.set("year", String(year));
    url.searchParams.set("make", make);
    url.searchParams.set("model", model);
    url.searchParams.set("job", job);

    const upstream = await fetch(url, {
      headers: {
        "x-api-key": env.OLP_API_KEY,
        "Accept": "application/json"
      }
    });

    const result = await upstream.json();

    if (!upstream.ok) {
      return json({
        error: "Labor lookup unsuccessful.",
        providerStatus: upstream.status
      }, 502);
    }

    return json({
      source: "Open Labor Project",
      vehicle: { year, make, model },
      requestedJob: job,
      result: result.data ?? null,
      meta: result.meta ?? null,
      attribution: "Labor data by Open Labor Project"
    });

  } catch (error) {
    console.error("TRC2 labor lookup failed:", error.name);
    return json({ error: "Labor lookup failed." }, 500);
  }
}
