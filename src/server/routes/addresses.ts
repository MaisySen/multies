import { Hono } from "hono";
import { assertMailboxNotHeld } from "../services/mail/archive-r111"; // R111
import type { AppEnv } from "../context";
import { parseBody, requireAdmin, requireAuth } from "../middleware";
import { HttpError } from "../lib/errors";
import { createAliasSchema, createMailboxSchema, updateAliasSchema, updateMailboxSchema } from "@/shared/schemas";
import { audit } from "../services/audit";
import {
  assertMayDeleteMailbox, assignMailboxOwner, convertLoginMailbox, createAlias, createMailbox, deleteAlias, deleteMailbox, listAliases, listMailboxes, makeMailboxShared, updateAlias, updateMailbox,
} from "../services/addresses";
import { deprovisionMailbox, syncQuota } from "../services/mailserver";
import { mailboxScope } from "../services/team";
import { myMailboxPrivacy, shareMailbox, sharingView, unshareMailbox } from "../services/mailbox-sharing-priv1a";
import { z } from "zod";

export function mailboxRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => {
      const { deps, auth } = c.var;
      // PRIV1b (P23): members get the mailboxes they can open; admins every team mailbox, and the personal ones they
      // can't open with only what the admin screens need. `openable` tells the app which is which.
      const [rows, scope] = await Promise.all([listMailboxes(deps.db, auth.orgId), mailboxScope(deps.db, auth)]);
      const open = scope ? new Set(scope) : null;
      const admin = auth.role === "owner" || auth.role === "admin";
      type Reduced = Pick<(typeof rows)[number], "id" | "address" | "displayName" | "personal" | "ownerUserId" | "status"> & { openable: false };
      return c.json({ mailboxes: rows.flatMap<((typeof rows)[number] & { openable: true }) | Reduced>((m) => !open || open.has(m.id) ? [{ ...m, openable: true }]
        : admin ? [{ id: m.id, address: m.address, displayName: m.displayName, personal: m.personal, ownerUserId: m.ownerUserId, status: m.status, openable: false }] : []) });
    })
    // PRIV1a (MB-366): personal mailboxes. My own and the ones shared with me; sharing (owner only) and the access log.
    .get("/privacy/mine", async (c) => c.json(await myMailboxPrivacy(c.var.deps, c.var.auth)))
    // Wave 2 review X3 (P37): the workspace owner makes a listed team mailbox at a member's sign in address theirs.
    .post("/:id/make-personal", async (c) => c.json({ mailbox: await convertLoginMailbox(c.var.deps, c.var.auth, c.req.param("id"), c.var.ip) }))
    .get("/:id/sharing", async (c) => c.json(await sharingView(c.var.deps, c.var.auth, c.req.param("id"))))
    .put("/:id/sharing/:userId", async (c) => {
      const { level, expiresAt, note } = await parseBody(c, z.object({
        level: z.enum(["read", "reply", "send_as"]),
        expiresAt: z.string().max(64).nullable().optional(),
        note: z.string().max(200).nullable().optional(),
      }));
      return c.json(await shareMailbox(c.var.deps, c.var.auth, c.req.param("id"), c.req.param("userId"), level, { expiresAt, note }));
    })
    .delete("/:id/sharing/:userId", async (c) => c.json(await unshareMailbox(c.var.deps, c.var.auth, c.req.param("id"), c.req.param("userId"))))
    .post("/:id/assign-owner", requireAdmin, async (c) => {
      const { ownerUserId } = await parseBody(c, z.object({ ownerUserId: z.string().trim().min(1, "Pick the person this address belongs to").max(64) }));
      const mailbox = await assignMailboxOwner(c.var.deps, c.var.auth, c.req.param("id"), ownerUserId, c.var.ip);
      return c.json({ mailbox });
    })
    .post("/:id/make-shared", async (c) => {
      const mailbox = await makeMailboxShared(c.var.deps, c.var.auth, c.req.param("id"), c.var.ip);
      return c.json({ mailbox });
    })
    .post("/", requireAdmin, async (c) => {
      const input = await parseBody(c, createMailboxSchema);
      const { auth, deps } = c.var;
      const m = await createMailbox(deps.db, auth.orgId, input, deps.config, { deps, userId: auth.userId, email: auth.email, ip: c.var.ip }); // PRIV1b (P37)
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "mailbox.created", targetType: "mailbox", targetId: m.id, metadata: { address: m.address, type: m.personal ? "personal" : "shared", ownerUserId: m.ownerUserId ?? null }, ip: c.var.ip }); // MB-8
      return c.json({ mailbox: m }, 201);
    })
    // PRIV1b (P7): open to the owner of a personal mailbox for its name and Reply-To; updateMailbox decides who may change what.
    .patch("/:id", async (c) => {
      const patch = await parseBody(c, updateMailboxSchema);
      // PRIV1b (P7, S1): members reach this now; an empty patch would fail in the update as a 500.
      if (!Object.values(patch).some((v) => v !== undefined)) throw new HttpError(422, "validation_failed", "Send a field to change.");
      const { auth, deps } = c.var;
      const m = await updateMailbox(deps.db, auth.orgId, c.req.param("id"), patch, auth);
      if (patch.quotaMb !== undefined) await syncQuota(deps, auth.orgId, m.id, m.quotaMb);
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "mailbox.updated", targetType: "mailbox", targetId: m.id, metadata: { address: m.address, ...patch }, ip: c.var.ip });
      return c.json({ mailbox: m });
    })
    // PRIV1b (P59): open to the owner of a personal mailbox; assertMayDeleteMailbox decides (team mailboxes: admins).
    .delete("/:id", async (c) => {
      const { auth, deps } = c.var;
      await assertMayDeleteMailbox(deps.db, auth.orgId, c.req.param("id"), auth);
      await assertMailboxNotHeld(deps, auth.orgId, c.req.param("id")); // R111: a mailbox on legal hold stays
      // Remove the mail server account first, so a failure there leaves nothing orphaned.
      await deprovisionMailbox(deps, auth.orgId, c.req.param("id"));
      const m = await deleteMailbox(deps.db, auth.orgId, c.req.param("id"), auth);
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "mailbox.deleted", targetType: "mailbox", targetId: m.id, metadata: { address: m.address }, ip: c.var.ip });
      return c.json({ ok: true });
    });
}

export function aliasRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json({ aliases: await listAliases(c.var.deps.db, c.var.auth.orgId) }))
    .post("/", requireAdmin, async (c) => {
      const input = await parseBody(c, createAliasSchema);
      const { auth, deps } = c.var;
      const a = await createAlias(deps.db, auth.orgId, input, auth.userId); // PRIV1b (P37)
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "alias.created", targetType: "alias", targetId: a.id, metadata: { address: a.address, destinations: a.destinations }, ip: c.var.ip });
      return c.json({ alias: a }, 201);
    })
    .patch("/:id", requireAdmin, async (c) => {
      const patch = await parseBody(c, updateAliasSchema);
      const { auth, deps } = c.var;
      const a = await updateAlias(deps.db, auth.orgId, c.req.param("id"), patch);
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "alias.updated", targetType: "alias", targetId: a.id, metadata: { address: a.address, ...patch }, ip: c.var.ip });
      return c.json({ alias: a });
    })
    .delete("/:id", requireAdmin, async (c) => {
      const { auth, deps } = c.var;
      const a = await deleteAlias(deps.db, auth.orgId, c.req.param("id"));
      await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "alias.deleted", targetType: "alias", targetId: a.id, metadata: { address: a.address }, ip: c.var.ip });
      return c.json({ ok: true });
    });
}
