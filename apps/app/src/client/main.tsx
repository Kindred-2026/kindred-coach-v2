import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import "./index.css";
import { Account } from "./routes/account.tsx";
import { Coach } from "./routes/coach.tsx";
import { Privacy, Terms } from "./routes/legal.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { Root } from "./routes/root.tsx";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
  },
});

const router = createBrowserRouter([
  // Readable by anyone, signed in or not.
  { path: "/privacy", Component: Privacy },
  { path: "/terms", Component: Terms },
  {
    path: "/",
    Component: Root,
    children: [
      { index: true, Component: Coach },
      { path: "account", Component: Account },
      { path: "*", Component: NotFound },
    ],
  },
]);

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
