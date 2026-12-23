"use client";

import { useState } from "react";
import { findPeople } from "@/modules/sales-team/rules";
import { Picker, type Choice } from "./picker";
import { NOBODY_FOUND } from "./salesperson-field";

type Props = {
  /** The form field that carries the person's id; empty for nobody. */
  name: string;
  label: string;
  people: Choice[];
  defaultId?: string | null;
  placeholder?: string;
  id?: string;
  className?: string;
};

/** Finds one person of the sales team by code or name, as a field of a form. */
export function PersonPicker({ name, label, people, defaultId = null, placeholder = "Type a name or code", id, className }: Props) {
  const [person, setPerson] = useState<Choice | null>(() => people.find((one) => one.id === defaultId) ?? null);
  const [nobody, setNobody] = useState(false);
  return (
    <div className={className}>
      <Picker id={id} what={(typed) => findPeople(people, typed)} label={label} value={person} onPick={setPerson} onUnknown={setNobody} placeholder={placeholder} />
      {/* Something typed that names nobody is sent as such, and refused: it is not taken for "nobody". */}
      <input type="hidden" name={name} value={person?.id ?? (nobody ? NOBODY_FOUND : "")} />
    </div>
  );
}
