import { permissionSuite } from "./mnet-permissions-suite";

permissionSuite("better-sqlite3", async () => ({ close: async () => undefined }));
