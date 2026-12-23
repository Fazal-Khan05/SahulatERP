# Logins and permissions, person by person (Round 2, `permissions`, migration 0060)

## The design (settled before the database part was written)

**A choice only takes away.** A person's role stays the starting point. For each of eleven areas the
owner can lower what the role gives: *No access*, *View only*, or (no choice) what the role gives.
A choice can never give more than the role. Giving more was not built, because it cannot be made
safe in one central place: about 560 checks ask "is this an accountant?", and the only central way
to make them say yes would be to have the database lie about the person's role, which would open
everything else that role opens. Someone who needs more gets a wider role, and then less of it.

**Where a choice is kept.** In two new columns of the person's membership: `area_limits` (null for
"as the role") and `may_invite`. Every policy and function already reads that row to learn the
role, so the choice is always as fresh as the role: it counts from the person's next click. A check
on the table says an owner has neither, whoever writes the row.

**How it reaches the 319 policies.** They are not edited. Every table gets *restrictive* policies
beside the ones it has (`area_select`, `area_insert`, `area_update`, `area_delete`). Postgres lets a
row through only if an old policy allows it **and** the restrictive one does, so the new ones can
only take away. Each asks one question, `app.may('{sales}', 'edit')`, once for a statement and not
once for a row. They are written by one function, `app.guard_table(table, read areas, write areas)`.

**How it reaches the functions.** The functions the app calls (posting, reports) read and write past
the policies, so each needs its own check. `app.guard_function(name, areas, 'view' or 'edit')` puts
one line at the start of the function as it stands, `PERFORM app.needs(...)`, and changes nothing
else in it. The functions called from inside others, and the triggers, are left alone: a person who
may post a sales invoice still moves stock and writes its journal without having those areas.
The posting engine, period locks and the audit trail are therefore exactly as they were.

**The ledger.** Without *Accounts and reports*, a person sees in the journals only the lines on the
accounts their other areas are about: cash and bank accounts for Cash and bank, supplier accounts
for Purchases, the stock account for Inventory. Otherwise a cash book would show no balance.

**What it costs.** One more small question for each table in a statement. Measured on the practice
company of the speed check (212,000 sales documents, a million journal lines), 142 lists and reports
as an accountant, best of three: 58.9 seconds in all before, 58.2 after, half a millisecond more for
the middle one, none over 3 seconds. A person with choices was timed on 44 lists and sales reports:
25.8 seconds in all without the checks, 26.9 with. The first way of asking was slower on the sales
lists (20 ms became 650), because Postgres guessed that each question turns away half the rows; the
comment in `app.guard_table()` says how it is asked instead, and a new policy should ask the same way.

**How nothing is forgotten.** `src/modules/tenant/areas.db.test.ts` asks the database itself, not a
list: every table in `public` must have an area policy for each thing the app's role may do to it,
and every function the app's role (or the file store's role) may call must start with the check, or
be on a short list in the test, each with its reason. A new table or function fails that test by
name, and so does an old function written out again without its check. In the app, a new permission
does not compile until it has an area.

The file store has no session of the app: its functions (of 0002, 0046 and 0059) read the role
straight from the membership by the person's sign-in. A restrictive policy there asks
`app.storage_may()`, which reads the choices the same way, beside all of them. The test holds that
for every way into the store, and names any function that reads the memberships itself and neither
asks about an area nor has a reason on its list.

## What was built

- **Settings, Members, a person, Permissions.** One line for each area the role has, set to *View
  and edit*, *View only* or *No access*, and a tick, *May invite people*. An area the role does not
  have is not offered. An owner's page says an owner can always do everything. Only an owner can
  open it, and nobody can open their own.
- **The members list** says under each role what was lowered, and who may invite.
- **Inviting.** The invite form has the same areas, so a person can be limited from their first
  day. Someone with the tick finds *Invite people* in the menu: the form, and only the invitations
  they made. They can give their own role or one that is inside it, never owner or auditor, never an
  area or a branch they do not have themselves, and never the tick.
- **What stops working for a limited person**: the menu entry, the buttons, the page by its address,
  the download, and the same query sent straight to the database.
- **The record.** Every change writes `member.access` in the activity log: who, when, before, after.
  Nobody but the function that makes the change can write that kind of row, and the same now holds
  for an invitation. The log itself shows a limited auditor only the rows of the areas they have,
  because a row can say a salary or a bank account.

| The eleven areas | |
|---|---|
| Sales | quotations, orders, deliveries, invoices, returns, sales reports |
| Customers | the customer list |
| Items and price lists | the item list and prices |
| Money received | receipts, cheques, follow-ups, statements, refunds, bad debts |
| Purchases and suppliers | suppliers, orders, bills, payments, imports, tax withheld |
| Inventory | stock, transfers, counts, what stock cost |
| Cash, bank and expenses | balances, daily expenses, transfers, reconciliation |
| Payroll | employees, salaries, payslips, staff loans |
| Commissions | plans, earnings, the sales team |
| Accounts and reports | journals, financial reports, tax, fixed assets, period close |
| Settings | company settings, members, files, the activity log |

Some areas need another: sales cannot be worked without the customer and item lists. The form says
so and does not save, and only asks it of a role that has both.

Error codes: SE510 a choice that is unknown or above the role; SE511 an owner cannot be limited;
SE512 an auditor cannot invite, or the role is wider than the inviter's; SE513 a bad address or a
branch the inviter does not have; SE514 already a member; SE515 the role changed while the page was open. A refusal of the area itself is
Postgres's own `42501`, as every refusal of a role is.

## Choices to confirm

The safest simple choice was taken in each. Any can be changed later.

1. **Permissions only take away.** To give someone more, change their role, then lower the rest.
2. **Reports go with their subject.** Sales reports are part of Sales, salary statements of Payroll.
   Profit and loss, the balance sheet, tax and fixed assets are all *Accounts and reports*.
3. **A new cash or bank account needs *Accounts and reports* too**, because it adds an account to
   the chart.
4. **Someone without *Accounts and reports* does not see the journal under a document**, and
   someone without Payroll or Cash and bank is told that tax on salaries or expenses is not shown to
   them on the withholding screens.
5. **An auditor never invites**, and nobody but an owner can invite an auditor or an owner.
6. **An invited person never gets the tick themselves.** Only an owner gives it.
7. **When the access of someone who invites is changed, their invitations that were not yet sent are
   cancelled**, also when an owner is made something less or let go. They can be made again.
8. **Changing a person's role keeps what was taken away, and takes the tick back.** Only making them
   an owner clears the choices. Something set to *View only* because that was all the old role had is
   not a choice, so after giving someone a wider role, look at their Permissions page.
9. **How logins are created**: see the next part.

## Creating a login with a password: not built, and the options

Today an invitation is recorded in the app and `npm run invites:send` is run on the founder's Mac:
that is the one place with the master key that can create accounts.

| | How it would work | For | Against |
|---|---|---|---|
| **A. The invitation link, sent by the worker** (recommended) | The owner or manager presses Invite. The background worker, which may hold the master key, sends the email. The person chooses their own password. | Nobody ever knows another person's password. The web app never holds the master key. Most of it exists: only a permanent place for the worker is missing. | Needs the worker to run all day, and the person needs an email address. |
| **B. The owner types a first password, the worker creates the login** | As A, but the password goes to the worker with the request, and must be changed at first sign-in. | Works for staff with no email of their own. | A password waits in the database until the worker takes it, the owner knows it, and "must change" has to be built and proved. |
| **C. The web app creates the login itself** | The master key is put in the web app. | Instant, nothing else to run. | One mistake in the web app would open every company's data. It breaks the project's own rule. Not advised. |

**Recommendation: A**, with the worker hosted as part of going live. B can be added later on top of A
if staff without email turn out to be common.

## Regions: room left, nothing built

A region is a question of *which rows*, and this is a question of *which areas*. The two do not
touch: a region would be one more column on the membership beside `branch_ids`, copied by the same
invitation functions, and one more restrictive policy on the tables that have customers. A regional
manager would then be a sales manager with a region and the tick.

## Adding a table or a function later

1. In the migration, for a table: `SELECT app.guard_table('name', '{sales}', '{sales}');` (areas to
   read, areas to change).
2. For a plpgsql function the app calls: `SELECT app.guard_function('name', '{sales}', 'edit');`
   after creating it. The same after writing an old function out again, or its check is lost.
3. For a kind of file: write `app.file_areas()` and, for who may upload, `app.file_upload_areas()`
   out again with the new line.
4. In the app, a permission with a new first word gets its area in `src/modules/tenant/areas.ts`.

5. A new kind of row in the activity log: give its first word an area in `app.audit_areas()`.
6. A report that is part of one area but shows another's figures (as a sales report shows what goods
   cost) must ask about the second area itself. The test cannot see that.

`areas.db.test.ts` fails with the name of whatever was forgotten in 1 to 5.

**The signed delivery receipts** (`0059_delivery_receipts`, merged before this) are in: the table, its
two functions, its rows in the activity log and its photos belong to *Sales*. They were the first
trial of the steps above, and the test named each one that was missing.

## The security review

An independent review found no way to raise one's own access, to touch an owner, to cross into another
company, or past the posting engine and the period locks. What it did find is fixed and tested:
salaries readable in the activity log without Payroll; the whole opening trial balance readable with
Purchases alone; the tick surviving a change of role; old invitations honoured after their maker lost
the right; what goods cost readable through a sales report without Inventory; salary tax readable
with Purchases; an invitation possible without its row in the log; and two owners saving at once.

Found after the review and fixed: someone who lost Sales could still open the delivery photos they
had brought themselves. Having brought a file now shows it only until it is attached to something.

## Limits, and what is left

- **Not checked before the merge**: storing and opening a real file (an expense receipt, a signed
  delivery photo, a company file) as a person with choices of their own. The local database has no
  file store, so only its rules were tested, in the database. Try one on the live site after the
  migration, together with the whole browser suite.
- The migration must be on the database before this version of the app runs. The old version of the
  app works on the new database, except that inviting someone gives an error until the new version
  is up: invitations are now made only through the function that writes the log.
- The migration cancels an invitation still waiting whose maker is no longer an owner.
- The down file refuses while any active member still has choices, the tick, or a waiting invitation
  with limits: taking the checks away would silently give people access back.
- A function that first takes hold of a row answers "not found" for a row that does not exist before
  it asks the area. It changes nothing before asking.
- A page opened by its address that someone's choices closed gives the sentence that page has always
  given a role without it, such as "Only an owner, an accountant or an auditor can see journals",
  also to an accountant who lost *Accounts and reports*. The menu does not lead them there.
- An area hides its own pages, tables and functions, not every mention of it. A supplier's payment
  still says which bank account it left, to someone without Cash and bank. The journals hold every
  area's postings, so **someone with Accounts and reports sees salary totals and the names on staff
  loans even without Payroll** (the form says so), and someone with Cash and bank sees them on the
  bank lines that paid them. To hide pay completely, take all three away.
