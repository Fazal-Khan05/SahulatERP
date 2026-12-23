# Salespeople by code and name (Round 1, `salesperson-employee`, migration 0058)

The founder decided: the salesperson on a sale is picked by employee code and name, not by login
email; any employee can be picked and earns commission, with or without a login; and there is no
share percentage beside the salesperson.

## The design

**One small record per person, `sales_people`: a code, a name, and nothing else about them.**
Everything that names a salesperson (a sale's credit, a plan, the hierarchy, commission earned and
paid) now points to it instead of to a login.

1. **The id did not change for anyone who has a login.** Their record carries the login's own id, so
   every stored sale, plan, commission row and payment already points to the right person. The
   migration rewrites none of them, and does not touch a journal.
2. **An employee with no login gets a record with an id of its own.** Its code and name are copied
   from the employee list and kept in step by the database.
3. **A login with no employee record gets a code (S-001, S-002 ...) and a name read off the email**
   ("ali.raza@..." reads "Ali Raza"), which the owner can correct. No employee record is made for
   them, so nobody appears on a payroll run because of this.
4. **A login given to someone who already sold without one.** Their commission stays under their own
   id, and the login's record says who it is (`same_as`). `app.my_sales_people()` answers "whose
   sales are mine", and for everyone else it is exactly the login's id, as before.
5. **Fifteen earlier functions and three policies** asked the login who sells. The migration changes
   those phrases only, in the function as it stands, and stops if one does not read as expected.
   Writing them out again could have lost what a later migration added.

How commission is worked out, released, approved and taken back is not changed. CNIC and pay stay on
the employee list, which the same people see as before.

## What was built

- **Settings, Sales team** (also linked from Commission plans and, for the owner, the sales form):
  code, name, whether they sign in, and whether they are offered for new sales. The owner adds
  someone by name (the code is optional), corrects a code or name, and stops or resumes offering
  them. It works with Payroll off.
- **One Salesperson box** on quotations, orders, invoices and counter sales, found by any part of
  the code or name. Stored as 100 underneath. No percentage and no second person.
- **Code and name everywhere a salesperson is shown**: sales documents, sales reports, plans, the
  hierarchy, commission earned, payments and statements, on screen and printed. Since the merge with Version 1.18
  also on printed invoices (all four templates), the balance summary and the product summary. Customers carry no
  salesperson, so the customer screens have nothing to change.
- **Old shared sales** keep their split, commission and reports. An old shared draft shows its split
  and keeps it unless one person is chosen.
- Someone who has left is not offered for new sales. An order they sold before leaving is still
  invoiced as theirs and still earns.

## Choices made, to confirm

1. Only the owner adds to the sales team or changes it.
2. Only the owner changes which login an existing employee has. Before, a payroll administrator
   could put their own login on any employee; now that would hand them that person's sales.
   They can still take a login off, and still add a new employee with their own login.
3. Everyone on the employee list is offered as a salesperson, office staff included. The owner can
   stop offering anyone. So those who can pick a salesperson can read every employee's code and name.
4. Someone added on the Sales team page and later put on the employee list with the same code and
   name is taken as the same person. Only the owner can do that.
5. When a quotation becomes an order and its salesperson has left, the order starts with nobody
   credited, for whoever checks it to choose.
6. A sale with nobody credited is still filed under whoever wrote it, as before.
7. A sale an accountant or storekeeper entered with nobody credited has no salesperson on the printed
   invoice, the balance summary or the sales register, even when they are on the employee list.
   Crediting them by name shows them.
8. The history on a sale ("submitted by ...") still shows the email of whoever did it. That is who
   pressed the button, not who sold.

## What is left

- **Commission on the payslip.** A payroll run still carries commission only for employees with a
  login of their own. Everyone else is paid from Commissions, Commission earned.
- A code given automatically (S-002) can be one the company wants for an employee. Saving that
  employee is then refused with a message, and the owner changes the code on the Sales team page.
- A login that already sold and an employee who already sold cannot be joined into one person.
- The migration holds the members and employee tables until it finishes, so everyone waits: 2 to 4
  seconds with 300,000 commission rows on this Mac. Run it at a quiet time.
- `app.salesperson_names()` from the invoice templates (0057) is no longer used: it knows members only.
- `app.sales_people()` (names by email) is still used for the history on a sale.

## How it was checked

- On a copy of a local database with five test companies, every stored sale, share, plan, commission
  row, payment and journal, and every statement and sales-by-salesperson report as each kind of
  member sees it, was written out before and after the migration: identical. The same on the
  300,000-row speed-check company.
- After merging Version 1.18 the first comparison was repeated on the test companies: identical. None of
  0053 to 0057 changes a function or policy this migration edits. The 300,000-row one was run before
  that merge.
- `src/modules/sales-team/sales-team.test.ts`: someone with no login sells, earns, has a return taken
  back and is paid; what a signed-in salesperson sees; each way a login and an employee are linked.
- The undo file was run on a copy: every function, policy, trigger and link is as it was. It refuses
  once someone without a login has a sale, a plan or commission.
- An independent review of the migration found that a payroll administrator could take over a
  salesperson's code by linking their own login, and six smaller points. All but the automatic-code
  point and the brief lock, listed above, were fixed.
