import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/overview")({
  beforeLoad: ({ search }) => {
    const params = (search ?? {}) as Record<string, unknown>;
    throw redirect({
      to: "/",
      search: {
        view: "overview",
        ...(typeof params.project === "string" ? { project: params.project } : {}),
      },
      replace: true,
    });
  },
});
