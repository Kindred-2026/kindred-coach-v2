import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import "./index.css";
import { Account } from "./routes/account.tsx";
import { Coach } from "./routes/coach.tsx";
import { Evening, Gratitude, Morning, TodaysEntry } from "./routes/entries.tsx";
import { Habits } from "./routes/habits.tsx";
import { History } from "./routes/history.tsx";
import { Privacy, Terms } from "./routes/legal.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { Reminders } from "./routes/reminders.tsx";
import { Root } from "./routes/root.tsx";
import { StopReminders } from "./routes/stop-reminders.tsx";
import { Day, Today } from "./routes/today.tsx";

const queryClient = new QueryClient({
  defaultOptions: {
    // "always": a request is tried even when the browser believes it is offline. It
    // then fails at once and is shown as a failure. Held back until the connection
    // returned, a save would sit on "Saving…" with nothing said.
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false, networkMode: "always" },
    mutations: { networkMode: "always" },
  },
});

const router = createBrowserRouter([
  // Readable by anyone, signed in or not.
  { path: "/privacy", Component: Privacy },
  { path: "/terms", Component: Terms },
  // Where the "stop these emails" link in a reminder lands. It works without signing in.
  { path: "/stop-reminders", Component: StopReminders },
  {
    path: "/",
    Component: Root,
    children: [
      { index: true, Component: Today },
      { path: "day/:day", Component: Day },
      { path: "day/:day/morning", Component: Morning },
      { path: "day/:day/evening", Component: Evening },
      { path: "day/:day/gratitude", Component: Gratitude },
      // Short addresses that always mean today's, for links from outside the app.
      { path: "morning", element: <TodaysEntry kind="morning" /> },
      { path: "evening", element: <TodaysEntry kind="evening" /> },
      { path: "gratitude", element: <TodaysEntry kind="gratitude" /> },
      { path: "habits", Component: Habits },
      { path: "history", Component: History },
      { path: "coach", Component: Coach },
      { path: "account", Component: Account },
      { path: "reminders", Component: Reminders },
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
