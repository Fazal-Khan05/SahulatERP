"use client";

import { useState } from "react";
import { Label } from "@/components/ui/label";
import { LEVEL_LABELS, type AreaChoice } from "@/modules/tenant/areas";

export const SELECT = "h-8 rounded-lg border border-input bg-card px-2 text-sm";

/** One choice for each area the role has. */
export function AreaFields({ idPrefix, choices }: { idPrefix: string; choices: AreaChoice[] }) {
  return (
    <div className="divide-y border-y">
      {choices.map(({ area, label, about, levels, level }) => (
        <div key={area} className="flex items-center justify-between gap-4 py-3 max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
          <div className="min-w-0">
            <Label htmlFor={`${idPrefix}-${area}`}>{label}</Label>
            <p id={`${idPrefix}-${area}-about`} className="mt-0.5 text-[13px] text-muted-foreground">
              {about}
            </p>
          </div>
          <select id={`${idPrefix}-${area}`} name={`area-${area}`} defaultValue={level} aria-describedby={`${idPrefix}-${area}-about`} className={`${SELECT} w-40 shrink-0 max-sm:h-10 max-sm:w-full`}>
            {levels.map((choice) => (
              <option key={choice} value={choice}>
                {LEVEL_LABELS[choice]}
              </option>
            ))}
          </select>
        </div>
      ))}
    </div>
  );
}

/** The role of the person invited and, once it is chosen, what they may do in each of its areas. */
export function InviteRole({ roles }: { roles: { role: string; label: string; choices: AreaChoice[] }[] }) {
  const [role, setRole] = useState("");
  const chosen = roles.find((r) => r.role === role);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="invite-role">Role</Label>
        <select id="invite-role" name="role" required value={role} onChange={(event) => setRole(event.target.value)} className={SELECT}>
          <option value="" disabled>
            Choose a role
          </option>
          {roles.map((r) => (
            <option key={r.role} value={r.role}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      {chosen && chosen.choices.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium underline-offset-4 hover:underline">Permissions</summary>
          <p className="my-2 text-muted-foreground">Left alone, they get what is shown here.</p>
          {/* A new role is a new set of fields, never the last role's choices. */}
          <AreaFields key={role} idPrefix="invite" choices={chosen.choices} />
        </details>
      ) : null}
    </>
  );
}
