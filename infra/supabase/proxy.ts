import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  isSupabaseTimeout,
  supabaseFetch,
  withSupabaseRefreshTimeout,
} from "@infra/supabase/timeout-fetch";

export async function updateSession(request: NextRequest) {
  // Avoid session/cookie churn for framework prefetch probes.
  const isPrefetch =
    request.headers.get("next-router-prefetch") === "1" ||
    request.headers.get("purpose") === "prefetch" ||
    request.headers.get("sec-purpose") === "prefetch";
  if (isPrefetch) {
    return NextResponse.next({
      request: {
        headers: request.headers,
      },
    });
  }

  // The public login page does not depend on the current session.
  // Submitting the form and opening other pages still verify authentication.
  if (
    request.nextUrl.pathname === "/login" &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    return NextResponse.next({
      request: {
        headers: request.headers,
      },
    });
  }

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabase = withSupabaseRefreshTimeout(createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: supabaseFetch },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          const changedCookies = cookiesToSet.filter(({ name, value }) => {
            const current = request.cookies.get(name)?.value;
            return current !== value;
          });

          if (changedCookies.length === 0) return;

          changedCookies.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );

          response = NextResponse.next({
            request,
          });

          changedCookies.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  ));

  // The landing page verifies the user with Supabase Auth before loading data.
  // Refresh and persist the session here without repeating that verification.
  if (
    request.nextUrl.pathname === "/landingPage" &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    await supabase.auth.getSession();
    return response;
  }

  // IMPORTANTE: Questo aggiorna la sessione se scaduta
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (user) {
    const pathname = request.nextUrl.pathname;

    // RSC paths that already load profiles via getSessionContext — skip proxy DB hit.
    // Still enforce must_reset_password on login/onboarding entry and other non-tool pages.
    const skipProfileCheck =
      pathname === "/landingPage" ||
      pathname.startsWith("/EUDR") ||
      pathname.startsWith("/timberRegulation") ||
      pathname.startsWith("/cloud-fsc") ||
      pathname.startsWith("/boscolog");

    if (skipProfileCheck) {
      return response;
    }

    const allowedWhenResetPending = [
      "/auth/reset-password",
      "/auth/callback",
      "/auth/recovery-callback",
      "/auth/auth-code-error",
      "/auth/invito-non-valido",
      "/auth/recupero-non-valido",
      "/auth/forgot-password",
      "/auth/onboarding-entry",
      "/onboarding",
      "/login",
    ];
    const isAllowedPath = allowedWhenResetPending.some(
      (allowedPath) =>
        pathname === allowedPath || pathname.startsWith(`${allowedPath}/`)
    );

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("must_reset_password")
      .eq("id", user.id)
      .maybeSingle();

    if (isSupabaseTimeout(profileError) && !isAllowedPath) {
      const unavailable = new NextResponse(
        "Il servizio non ha risposto in tempo. Riprova tra qualche istante.",
        {
          status: 503,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Retry-After": "10",
          },
        }
      );
      response.cookies.getAll().forEach((cookie) => unavailable.cookies.set(cookie));
      return unavailable;
    }

    if (profile?.must_reset_password && !isAllowedPath) {
      const redirectUrl = request.nextUrl.clone();
      redirectUrl.pathname = "/auth/reset-password";
      redirectUrl.search = "";
      return NextResponse.redirect(redirectUrl);
    }
  }

  return response;
}