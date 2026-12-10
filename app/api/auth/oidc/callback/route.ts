import { cookies } from "next/headers";
import { authConfig, createSession, isHttps, oidcAdmission } from "@/app/lib/server/auth";
import { client, oidcConfiguration, redirectUri } from "@/app/lib/server/oidc";
import { unseal } from "@/app/lib/server/vault";

const OIDC_FLOW_COOKIE = "jvinu_oidc";

export async function GET(request: Request) {
  const { oidc } = authConfig();
  const fail = (code: string) => Response.redirect(new URL(`/login?error=${code}`, oidc?.publicUrl ?? request.url), 303);
  if (!oidc) return fail("oidc-disabled");

  const store = await cookies();
  const flow = unseal<{ verifier: string; state: string; nonce: string; at: number }>(store.get(OIDC_FLOW_COOKIE)?.value ?? "");
  store.delete(OIDC_FLOW_COOKIE);
  if (!flow || Date.now() - flow.at > 600_000) return fail("oidc-expired");

  try {
    const config = await oidcConfiguration(oidc);
    // Validate against the URL the IdP was told to call, not whatever host we're behind.
    const callback = new URL(redirectUri(oidc));
    callback.search = new URL(request.url).search;
    const tokens = await client.authorizationCodeGrant(config, callback, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) return fail("oidc-failed");
    // Checked on every sign-in, even though authConfig already refuses an empty list without
    // JVINU_OIDC_ALLOW_ANY.
    const admitted = oidcAdmission(claims, oidc);
    if (!admitted) return fail("not-allowed");
    const shown = typeof claims.email === "string" ? claims.email : undefined;
    const name = (typeof claims.name === "string" && claims.name) || shown || String(claims.sub);
    await createSession({ id: `oidc:${claims.sub}`, name, email: admitted.email, provider: "oidc" }, isHttps(request));
    return Response.redirect(new URL("/dashboard", oidc.publicUrl), 303);
  } catch (error) {
    console.error("[oidc] callback failed", error);
    return fail("oidc-failed");
  }
}
