import { createFileRoute } from "@tanstack/react-router";
import { getConsentRequest } from "@/api/oauth";
import { ConsentPage } from "@/components/oauth/ConsentPage";

export const Route = createFileRoute("/oauth/consent")({
  validateSearch: (search: Record<string, unknown>) => ({
    request: typeof search.request === "string" ? search.request : "",
  }),
  loaderDeps: ({ search }) => ({ request: search.request }),
  loader: ({ deps }) => getConsentRequest({ data: deps.request }),
  head: () => ({ meta: [{ title: "アプリの接続 | Roadmap Studio" }] }),
  component: ConsentRoute,
});

function ConsentRoute() {
  const { user } = Route.useRouteContext();
  return <ConsentPage request={Route.useLoaderData()} userEmail={user!.email} />;
}
