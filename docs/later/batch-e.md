# Batch E: stock sent between branches, and Settings, Members (2026-12-02; not a numbered step of the plan)

Two gaps found comparing the product with Fast Accounts. Version 1.9. Migration
`drizzle/0050_branch_transfers_members.sql` on this branch (it is batch E's 0052: the check
refuses a gap in the numbers, so it is numbered after main here and renumbered at merge).

## What it does

- **Send to another branch** (Stock, Transfers, under the ordinary transfers: a card "Between
  branches" with a button). From one of the member's own warehouses to any warehouse of another
  branch; date, note, lines of item and quantity. One button sends it whole, numbered
  BT-2627-00001: the goods leave at their average cost and are *on the way*.
- **Receive** (the transfer's own page, for the receiving branch): the day the goods arrived; all
  of it arrives in the receiving warehouse worth exactly what it left at. The list marks
  transfers "To receive" for the branch they are coming to.
- The books: sent, in the sending branch, debit 1320 *Stock moving between branches*, credit
  Stock in trade; received, in the receiving branch, debit Stock in trade, credit 1320. Every
  journal balances in its own branch and each branch's stock account equals what its warehouses
  hold, before, during and after. For the whole company 1320 is what is on the road; for one
  branch it is where it stands with the others (sender debit, receiver credit), which cancels in
  the company's books. Only these two journals post to 1320.
- **Settings, Members** (owner): each member's role, branches and status. For anyone but
  themselves the owner can change the role and branches, *Deactivate*, and *Let back in*. Invite
  is as before: recorded here, sent by email from the sign-in service by `npm run invites:send`.
  Each change is an audit row with before and after (Settings, Activity). The auditor still sees
  the list, without the buttons.
- **A deactivated member's session stops at its next request**: the database's own
  `app.tenant_id()`, `app.tenant_role()` and `app.tenant_branch_ids()` answer only for an active
  membership, so every policy refuses them from their next transaction, and the app reloads the
  membership on every request (`getTenantSession`), so they land on "No company yet". Nothing in
  the browser (cookie, open page, server action) carries their role. Their history stays.

## Decided for Fazal, to confirm

1. **Two steps, sent then received**, not one: a lorry takes days, and the goods are in neither
   warehouse meanwhile. One step would put them in Lahore's stock while still on the road.
2. **No draft and no cancel** for a transfer between branches. It is sent whole with one button
   (pressed twice, it is still one transfer). Sent wrongly: Lahore receives it and sends it back.
3. **All of it is received.** Goods short or broken on the way: receive everything, then take
   the loss out with a stock adjustment, which records why.
4. **One new account, 1320 Stock moving between branches**, rather than reusing 1310 Goods in
   transit, which is kept for import charges of shipments.
5. **The receipt journal has no reference number of its own** (a number belongs to one journal);
   its memo names the BT number.
6. **Who:** owner, accountant and warehouse send and receive, as for transfers today; a member of
   one branch sends only from theirs and receives only into theirs. The warehouse never sees what
   the goods cost; an accountant of the receiving branch only sees it once they have arrived.
7. **Nothing is sent or received on a day after today** (Pakistan time), and a receipt is not
   dated before the day sent. A company that already used code 1320 for an account of its own
   gets the new account as 1320-BT.
8. **Members:** the owner can also *let back in* a deactivated member (the brief asked only for
   deactivating; undoing a mistake seemed needed). An owner cannot change or deactivate
   themselves; another owner can. The auditor keeps seeing the list, read-only, as before.
9. **A deactivated member cannot be invited again** (they are still a member): let them back in.

## Not done, for later

- No "Needs attention" entry for transfers waiting to be received; the transfers list marks them.
- Stock valuation does not show the goods on the road as a line; 1320 in the trial balance does.
- Cancelling a pending invitation, and sending invitations from the screen (still
  `npm run invites:send`, which holds the service-role key).
- Signing a deactivated member out of the sign-in service: not needed for the company's data
  (the database refuses them), but their sign-in still works for any other company they are in.

## Error codes

SE290 to SE297 (track B's range) for transfers between branches, SE081 to SE084 for members; the
migration's opening comment lists them.
