import { lazyPage } from "@/web/components/lazy-page";

export const AdminConsolePage = lazyPage(() => import("./admin-console"), "AdminConsolePage");
export const DelegationsPage = lazyPage(() => import("./delegations"), "DelegationsPage");
export const SsoScimPage = lazyPage(() => import("./sso-scim"), "SsoScimPage");
export const DataRequestsSettings = lazyPage(() => import("./data-requests-r112"), "DataRequestsSettings");
export const ToursSettings = lazyPage(() => import("./tours-settings-r130"), "ToursSettings");
export const AuthEmailSettings = lazyPage(() => import("./auth-email-settings"), "AuthEmailSettings");
export const ChannelsSettings = lazyPage(() => import("./channels-settings"), "ChannelsSettings");
export const MailAppsSettings = lazyPage(() => import("./mail-apps"), "MailAppsSettings");
export const ImportSettings = lazyPage(() => import("./data-move"), "ImportExportSettings");
