/**
 * OPS1: the operator console routes, code-split away from the main workspace router bundle so
 * ordinary workspace visitors never download operator console route metadata or page references.
 */
import { Route, Routes } from "react-router";
import { lazyPage } from "@/web/components/lazy-page";
import { ConsoleLayout } from "@/web/layouts/console";
import { NotFound } from "@/web/pages/not-found";

const ConsoleOverviewPage = lazyPage(() => import("./overview"), "ConsoleOverviewPage");
const ConsoleWorkspacesPage = lazyPage(() => import("./workspaces/list"), "ConsoleWorkspacesPage");
const ConsoleWorkspaceDetailPage = lazyPage(() => import("./workspaces/detail"), "ConsoleWorkspaceDetailPage");
const ConsoleUsersPage = lazyPage(() => import("./users/list"), "ConsoleUsersPage");
const ConsoleUserDetailPage = lazyPage(() => import("./users/detail"), "ConsoleUserDetailPage");
const ConsoleBillingPage = lazyPage(() => import("./billing"), "ConsoleBillingPage");
const ConsoleMailPage = lazyPage(() => import("./mail"), "ConsoleMailPage");
const ConsoleAgentsPage = lazyPage(() => import("./agents"), "ConsoleAgentsPage");
const ConsoleDeveloperPage = lazyPage(() => import("./developer"), "ConsoleDeveloperPage");
const ConsoleJobsPage = lazyPage(() => import("./jobs"), "ConsoleJobsPage");
const ConsoleModerationPage = lazyPage(() => import("./moderation"), "ConsoleModerationPage");
const ConsoleFlagsPage = lazyPage(() => import("./flags"), "ConsoleFlagsPage");
const ConsoleSystemPage = lazyPage(() => import("./system"), "ConsoleSystemPage");
const ConsoleMobilePage = lazyPage(() => import("./mobile"), "ConsoleMobilePage");
const ConsoleAnnouncementsPage = lazyPage(() => import("./announcements"), "ConsoleAnnouncementsPage");
const ConsoleFeedbackPage = lazyPage(() => import("./feedback"), "ConsoleFeedbackPage");
const ConsoleOperatorsPage = lazyPage(() => import("./operators"), "ConsoleOperatorsPage");
const ConsoleAuditPage = lazyPage(() => import("./audit"), "ConsoleAuditPage");

export function ConsoleRouter() {
  return (
    <Routes>
      <Route element={<ConsoleLayout />}>
        <Route index element={<ConsoleOverviewPage />} />
        <Route path="workspaces" element={<ConsoleWorkspacesPage />} />
        <Route path="workspaces/:id" element={<ConsoleWorkspaceDetailPage />} />
        <Route path="workspaces/:id/:tab" element={<ConsoleWorkspaceDetailPage />} />
        <Route path="users" element={<ConsoleUsersPage />} />
        <Route path="users/:id" element={<ConsoleUserDetailPage />} />
        <Route path="billing" element={<ConsoleBillingPage />} />
        <Route path="mail" element={<ConsoleMailPage />} />
        <Route path="agents" element={<ConsoleAgentsPage />} />
        <Route path="developer" element={<ConsoleDeveloperPage />} />
        <Route path="jobs" element={<ConsoleJobsPage />} />
        <Route path="moderation" element={<ConsoleModerationPage />} />
        <Route path="flags" element={<ConsoleFlagsPage />} />
        <Route path="system" element={<ConsoleSystemPage />} />
        <Route path="mobile" element={<ConsoleMobilePage />} />
        <Route path="announcements" element={<ConsoleAnnouncementsPage />} />
        <Route path="feedback" element={<ConsoleFeedbackPage />} />
        <Route path="operators" element={<ConsoleOperatorsPage />} />
        <Route path="audit" element={<ConsoleAuditPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
