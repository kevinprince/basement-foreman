// Verify the JWT that Cloudflare Access adds to requests it has let through.
// https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

type Jwk = JsonWebKey & { kid: string };
let cachedKeys: { at: number; keys: Jwk[] } | null = null;

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const decode = (s: string) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function keys(teamDomain: string): Promise<Jwk[]> {
  if (cachedKeys && Date.now() - cachedKeys.at < 3600_000) return cachedKeys.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: ${res.status}`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  cachedKeys = { at: Date.now(), keys };
  return keys;
}

/** Returns the signed-in user's email, or null if the request didn't come through Access. */
export async function accessUser(req: Request, teamDomain?: string, aud?: string): Promise<string | null> {
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token || !teamDomain || !aud) return null;
  const [h, p, sig] = token.split(".");
  if (!h || !p || !sig) return null;
  try {
    const header = decode(h);
    const payload = decode(p);
    const now = Math.floor(Date.now() / 1000);
    const auds: string[] = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (header.alg !== "RS256" || !auds.includes(aud) || payload.iss !== `https://${teamDomain}`) return null;
    if (typeof payload.exp !== "number" || payload.exp < now) return null;
    const jwk = (await keys(teamDomain)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
    return ok ? String(payload.email ?? payload.sub ?? "access-user") : null;
  } catch {
    return null;
  }
}
