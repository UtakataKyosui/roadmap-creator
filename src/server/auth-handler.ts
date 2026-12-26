import { type Auth, AuthNotConfiguredError, getAuth } from "./better-auth";

// 認証の環境変数が未設定なら503を返す。
export const withAuth = async (run: (auth: Auth) => Promise<Response>) => {
  try {
    return await run(getAuth());
  } catch (error) {
    if (error instanceof AuthNotConfiguredError) {
      return Response.json(
        { code: "internal", message: "認証が設定されていません" },
        { status: 503 },
      );
    }
    throw error;
  }
};

// Better Authに要求を渡す。
export const handleAuthRequest = (request: Request) => withAuth((auth) => auth.handler(request));
