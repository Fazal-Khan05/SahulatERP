import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { audit, enterTenant, isUuid, withTenant } from "@/db";
import { UserError, pgCode } from "@/lib/errors";
import { isColour } from "@/modules/letterhead/rules";
import { printSettings } from "@/modules/letterhead/schema";
import { selectMyMemberships } from "./queries";
import {
  MODULES,
  branchNameSchema,
  can,
  checkLogo,
  checkModuleChange,
  companyNameSchema,
  firstIssue,
  inviteSchema,
  mayBeInviter,
  memberAccessSchema,
  memberChangeSchema,
  productNameSchema,
  readLimits,
  resolveModules,
  rolesToGive,
  type MembershipSummary,
  type ModuleKey,
  type TenantContext,
} from "./rules";
import { branches, modulesEnabled, settings } from "./schema";

// The transactional handlers. Each one checks the role, makes its change and writes its audit
// row in a single transaction, so neither is ever stored without the other.

const UNIQUE_VIOLATION = "23505";

/** Creates a company and makes the user its owner. Returns the new tenant id. */
export async function createCompany(user: { id: string; email: string }, rawName: unknown): Promise<string> {
  const name = companyNameSchema.safeParse(rawName);
  if (!name.success) throw new UserError(firstIssue(name.error));
  return withTenant(user.id, null, async (tx) => {
    const rows = await tx.execute<{ id: string }>(sql`select app.create_tenant(${name.data}, ${user.email}) as id`);
    const tenantId = rows[0].id;
    // The rest of this transaction runs inside the new company, so its first audit row is its own.
    await enterTenant(tx, user.id, tenantId);
    await audit(
      tx,
      { userId: user.id, tenantId, role: "owner" },
      { action: "tenant.create", entity: "tenant", entityId: tenantId, after: { name: name.data } },
    );
    return tenantId;
  });
}

export async function createBranch(ctx: TenantContext, rawName: unknown): Promise<{ id: string; name: string }> {
  if (!can(ctx, "branch.create")) throw new UserError("Only an owner can add a branch.");
  const name = branchNameSchema.safeParse(rawName);
  if (!name.success) throw new UserError(firstIssue(name.error));
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx
        .insert(branches)
        .values({ tenantId: ctx.tenantId, name: name.data, createdBy: ctx.userId })
        .returning({ id: branches.id, name: branches.name });
      await audit(tx, ctx, { action: "branch.create", entity: "branch", entityId: row.id, after: { name: row.name } });
      return row;
    });
  } catch (error) {
    if (pgCode(error) === UNIQUE_VIOLATION) throw new UserError("A branch with this name already exists.");
    throw error;
  }
}

/**
 * Records an invitation. An owner may invite anyone; a person with the owner's tick only someone
 * who gets no role, branch or area they do not have themselves. The database's own function
 * checks all of that again, cuts the areas to theirs and writes the audit row
 * (drizzle/0059_member_permissions.sql). The account itself is created by `npm run invites:send`, which holds the
 * service-role key; the web app never does.
 */
export async function inviteMember(ctx: TenantContext, raw: unknown): Promise<{ id: string }> {
  if (!can(ctx, "member.invite")) throw new UserError("Only an owner, or someone the owner allows, can invite people.");
  const input = inviteSchema.safeParse(raw);
  if (!input.success) throw new UserError(firstIssue(input.error));
  const { email, role, branchIds, choices } = input.data;
  if (!rolesToGive(ctx.role).includes(role)) throw new UserError(MORE_THAN_MINE);
  const read = readLimits(role, choices ?? {}, ctx);
  if (!read.ok) throw new UserError(read.reason);
  try {
    return await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      const [row] = await tx.execute<{ id: string }>(
        sql`select app.invite_member(${email}, ${role}::public.member_role, ${branchIds === null ? null : `{${branchIds.join(",")}}`}::uuid[], ${read.limits === null ? null : JSON.stringify(read.limits)}::jsonb) as id`,
      );
      return { id: row.id };
    });
  } catch (error) {
    const code = pgCode(error);
    if (code === UNIQUE_VIOLATION) throw new UserError("This person already has a pending invitation.");
    if (code === "SE512") throw new UserError(MORE_THAN_MINE);
    if (code === "SE513") throw new UserError(ctx.branchIds === null ? "Choose branches from this company." : "Choose from the branches you work in.");
    if (code === "SE514") throw new UserError("This person is already a member.");
    if (code === "42501") throw new UserError("Only an owner, or someone the owner allows, can invite people.");
    throw error;
  }
}

const MORE_THAN_MINE = "You can only invite someone to a role that does no more than yours.";

/** What to tell an owner whose change to a member the database refused, or null for anything unexpected. */
function memberRefusal(error: unknown): UserError | null {
  const code = pgCode(error);
  if (code === "SE081") return new UserError("That person is not a member of this company.");
  if (code === "SE082") return new UserError("You cannot change your own role, branches or permissions, or deactivate yourself. Another owner can.");
  if (code === "SE083") return new UserError("The company must keep at least one active owner. Make someone else an owner first.");
  if (code === "SE084") return new UserError("Choose a role, and branches of this company or every branch. An owner always has every branch.");
  if (code === "SE510") return new UserError("Nobody can be given more than their role has. Open the page again.");
  if (code === "SE511") return new UserError("An owner can always do everything.");
  if (code === "SE515") return new UserError("This person's role has changed since you opened this page. Open it again.");
  if (code === "SE512") return new UserError("An auditor only looks, so cannot invite people.");
  if (code === "42501") return new UserError("Only an owner can change members.");
  return null;
}

/**
 * Changes a member's role and branches. The database's own function checks again that the caller
 * is an owner, refuses an owner changing themselves and anything that leaves no active owner, and
 * writes the audit row with before and after. Changing nothing writes nothing.
 */
export async function changeMember(ctx: TenantContext, raw: unknown): Promise<void> {
  if (!can(ctx, "member.manage")) throw new UserError("Only an owner can change members.");
  const input = memberChangeSchema.safeParse(raw);
  if (!input.success) throw new UserError(firstIssue(input.error));
  const { userId, role, branchIds } = input.data;
  if (userId === ctx.userId) throw new UserError("You cannot change your own role or branches. Another owner can.");
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) =>
      tx.execute(sql`select app.change_member(${userId}::uuid, ${role}::public.member_role, ${branchIds === null ? null : `{${branchIds.join(",")}}`}::uuid[])`),
    );
  } catch (error) {
    throw memberRefusal(error) ?? error;
  }
}

/**
 * Deactivates a member (`active` false) or lets them back in. A deactivated member keeps their
 * history and can no longer enter the company: from their next request on, the database answers
 * nothing for them in it (see drizzle/0050_branch_transfers_members.sql).
 */
export async function setMemberActive(ctx: TenantContext, rawUserId: unknown, active: boolean): Promise<void> {
  if (!can(ctx, "member.manage")) throw new UserError("Only an owner can change members.");
  // Arguments bound to a server action come back from the browser as it sent them.
  if (typeof active !== "boolean") throw new UserError("Choose whether the member is active.");
  if (!isUuid(rawUserId)) throw new UserError("Choose a member from the list.");
  const userId = rawUserId;
  if (userId === ctx.userId) throw new UserError("You cannot deactivate yourself. Another owner can.");
  try {
    await withTenant(ctx.userId, ctx.tenantId, (tx) => tx.execute(sql`select app.set_member_active(${userId}::uuid, ${active})`));
  } catch (error) {
    throw memberRefusal(error) ?? error;
  }
}

/**
 * Saves what one person may see and do, area by area, and whether they may invite people. Only an
 * owner does this, and never to themselves or to another owner. It counts from the person's next
 * click. Changing nothing writes nothing.
 */
export async function setMemberAccess(ctx: TenantContext, raw: unknown): Promise<void> {
  if (!can(ctx, "member.manage")) throw new UserError("Only an owner can change members.");
  const input = memberAccessSchema.safeParse(raw);
  if (!input.success) throw new UserError(firstIssue(input.error));
  const { userId, role, choices, mayInvite } = input.data;
  if (userId === ctx.userId) throw new UserError("You cannot change your own permissions. Another owner can.");
  if (role === "owner") throw new UserError("An owner can always do everything.");
  if (mayInvite && !mayBeInviter(role)) throw new UserError("An auditor only looks, so cannot invite people.");
  const read = readLimits(role, choices);
  if (!read.ok) throw new UserError(read.reason);
  try {
    await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
      await tx.execute(sql`select app.set_member_access(${userId}::uuid, ${role}::public.member_role, ${read.limits === null ? null : JSON.stringify(read.limits)}::jsonb, ${mayInvite})`);
    });
  } catch (error) {
    throw memberRefusal(error) ?? error;
  }
}

/**
 * Saves what the company calls the product and, optionally, its logo.
 * `logo`: bytes to set a new one, null to remove it, undefined to leave it alone.
 * `logoAccent`: the colour the browser found in a new logo, for printed documents; it is kept
 * beside any colour the owner chose, which wins.
 */
export async function updateBranding(
  ctx: TenantContext,
  input: { productName: unknown; logo?: Uint8Array | null; logoAccent?: unknown },
): Promise<void> {
  if (!can(ctx, "branding.update")) throw new UserError("Only an owner can change these settings.");
  const name = productNameSchema.safeParse(input.productName);
  if (!name.success) throw new UserError(firstIssue(name.error));

  let logo: { logo: Uint8Array | null; logoContentType: string | null } | undefined;
  if (input.logo === null) logo = { logo: null, logoContentType: null };
  if (input.logo instanceof Uint8Array) {
    const checked = checkLogo(input.logo);
    if (!checked.ok) throw new UserError(checked.reason);
    logo = { logo: input.logo, logoContentType: checked.contentType };
  }

  await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const [existing] = await tx
      .select({ id: settings.id, productName: settings.productName, hasLogo: sql<boolean>`${settings.logo} is not null` })
      .from(settings)
      .where(eq(settings.tenantId, ctx.tenantId));

    let id: string;
    if (existing) {
      id = existing.id;
      await tx
        .update(settings)
        .set({ productName: name.data, ...logo, updatedAt: sql`now()`, updatedBy: ctx.userId })
        .where(eq(settings.tenantId, ctx.tenantId));
    } else {
      const [row] = await tx
        .insert(settings)
        .values({ tenantId: ctx.tenantId, productName: name.data, ...logo, createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning({ id: settings.id });
      id = row.id;
    }
    if (logo) {
      const logoAccent = logo.logo !== null && isColour(input.logoAccent) ? input.logoAccent : null;
      await tx
        .insert(printSettings)
        .values({ tenantId: ctx.tenantId, logoAccent, createdBy: ctx.userId, updatedBy: ctx.userId })
        .onConflictDoUpdate({ target: printSettings.tenantId, set: { logoAccent, updatedAt: sql`now()`, updatedBy: ctx.userId } });
    }
    const hadLogo = existing?.hasLogo ?? false;
    // The audit row says whether there is a logo, never the image itself.
    await audit(tx, ctx, {
      action: "settings.update",
      entity: "settings",
      entityId: id,
      before: existing ? { productName: existing.productName, logo: hadLogo } : null,
      after: { productName: name.data, logo: logo ? logo.logo !== null : hadLogo, ...(logo?.logo && isColour(input.logoAccent) ? { logoColour: input.logoAccent } : {}) },
    });
  });
}

/** Switches a module on or off for the company, within the dependency rules. */
export async function setModuleEnabled(ctx: TenantContext, rawModule: unknown, enabled: boolean): Promise<void> {
  if (!can(ctx, "module.update")) throw new UserError("Only an owner can switch modules.");
  if (typeof rawModule !== "string" || !(MODULES as readonly string[]).includes(rawModule)) {
    throw new UserError("That module does not exist.");
  }
  const key = rawModule as ModuleKey;

  await withTenant(ctx.userId, ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({ id: modulesEnabled.id, module: modulesEnabled.module, enabled: modulesEnabled.enabled })
      .from(modulesEnabled)
      .where(eq(modulesEnabled.tenantId, ctx.tenantId));
    const choices: Partial<Record<ModuleKey, boolean>> = {};
    for (const row of rows) choices[row.module] = row.enabled;
    const state = resolveModules(choices);

    if (state[key] === enabled) return; // Already so; nothing to change or record.
    const verdict = checkModuleChange(state, key, enabled);
    if (!verdict.ok) throw new UserError(verdict.reason);

    const existing = rows.find((row) => row.module === key);
    let id: string;
    if (existing) {
      id = existing.id;
      await tx
        .update(modulesEnabled)
        .set({ enabled, updatedAt: sql`now()`, updatedBy: ctx.userId })
        .where(and(eq(modulesEnabled.tenantId, ctx.tenantId), eq(modulesEnabled.module, key)));
    } else {
      const [row] = await tx
        .insert(modulesEnabled)
        .values({ tenantId: ctx.tenantId, module: key, enabled, createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning({ id: modulesEnabled.id });
      id = row.id;
    }
    await audit(tx, ctx, {
      action: "module.update",
      entity: "module",
      entityId: id,
      before: { module: key, enabled: !enabled },
      after: { module: key, enabled },
    });
  });
}

export type AuthEvent =
  | "auth.sign_in"
  | "auth.sign_out"
  | "auth.sign_out_everywhere"
  | "auth.password_set"
  | "auth.two_step_passed"
  | "auth.two_step_failed"
  | "auth.two_step_on"
  | "auth.two_step_off";

/** What a sign-in history row says besides who and when: how, from what device, from where. */
export type AuthEventDetail = {
  method?: "password" | "recovery" | "invite";
  device?: string;
  address?: string | null;
};

/**
 * Writes a sign-in, sign-out, password change or two-step event to the audit log of every company
 * the user is an active member of, in one transaction: every company gets its row or none does.
 * A user with no company yet has no log to write to.
 */
export async function recordAuthEvent(
  userId: string,
  action: AuthEvent,
  detail?: AuthEventDetail,
): Promise<MembershipSummary[]> {
  return withTenant(userId, null, async (tx) => {
    const active = await selectMyMemberships(tx, userId);
    for (const membership of active) {
      await enterTenant(tx, userId, membership.tenantId);
      await audit(
        tx,
        { userId, tenantId: membership.tenantId, role: membership.role },
        { action, entity: "user", entityId: userId, after: detail ?? null },
      );
    }
    return active;
  });
}
