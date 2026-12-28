"use client";

import { cn } from "@byline/newsroom-ui/lib/utils";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger } from "@byline/newsroom-ui/ui/combobox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { useQuery } from "@tanstack/react-query";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { getJson, query, type Paginated } from "./api";
import type { Id, NamedDoc } from "./types";

export type Option = { id: Id; label: string };

export const relationshipOptionsKey = (collection: string) => ["byline", "relationship-options", collection] as const;

/** Options for a relationship, read with the signed-in user's access. */
export function useOptions(api: string, collection: string, labelField: "name" | "title" | "label", where: Record<string, string> = {}) {
  return useQuery({
    queryKey: [...relationshipOptionsKey(collection), api, labelField, where],
    queryFn: async () => {
      const result = await getJson<Paginated<NamedDoc>>(api, `/${collection}${query({ pagination: "false", depth: 0, sort: labelField, ...where })}`);
      return result.docs.map((doc) => ({ id: doc.id, label: String(doc[labelField] ?? doc.id) }));
    }
  }).data ?? [];
}

const triggerClass = "-ml-2 h-auto min-h-7 max-w-full justify-start px-2 py-1 text-left font-normal whitespace-normal";
/**
 * With an `icon`, a picker is a compact outlined chip that stands without a visible label (the line under
 * the deck in Write): the icon and value say what it is, the open menu names it. Without one it is the quiet
 * control beside a `Property` label.
 */
const chipClass = "max-w-full justify-start gap-1.5 pr-1.5 pl-2 font-normal";
const same = (a: Option, b: Option) => String(a.id) === String(b.id);

export function MultiPicker({ label, placeholder, options, value, onChange, disabled, footer, icon: Icon, shown = Infinity }: { label: string; placeholder: string; options: Option[]; value: Id[]; onChange: (ids: Id[]) => void; disabled?: boolean; footer?: ReactNode; icon?: LucideIcon; /** How many names the control spells out before "+2". */ shown?: number }) {
  // Keep selected values that have no loaded option yet (e.g. while options load), in order.
  const selected = value.map((id) => options.find((option) => String(option.id) === String(id)) ?? { id, label: "…" });
  const names = selected.map((option) => option.label).join(", ");
  const extra = selected.length - shown;
  const summary = extra > 0 ? `${selected.slice(0, shown).map((option) => option.label).join(", ")} +${extra}` : names;
  return (
    <Combobox multiple items={options} value={selected} onValueChange={(next: Option[]) => onChange(next.map((option) => option.id))} itemToStringLabel={(option: Option) => option.label} isItemEqualToValue={same} disabled={disabled}>
      <ComboboxTrigger render={<Button type="button" variant={Icon ? "outline" : "ghost"} size={Icon ? "sm" : "default"} className={Icon ? cn(chipClass, "text-sm") : triggerClass} aria-label={`${label}: ${names || "none"}`} disabled={disabled} />}>
        {Icon ? <Icon data-icon="inline-start" className="text-muted-foreground" aria-hidden="true" /> : null}
        <span className={cn("truncate", !names && "text-muted-foreground")}>{summary || placeholder}</span>
      </ComboboxTrigger>
      <ComboboxContent className={Icon ? "min-w-64" : undefined}>
        <ComboboxInput showTrigger={false} aria-label={`Search ${label.toLowerCase()}`} placeholder={Icon ? `Search ${label.toLowerCase()}…` : "Search…"} />
        <ComboboxEmpty>Nothing found.</ComboboxEmpty>
        <ComboboxList>{(option: Option) => <ComboboxItem key={String(option.id)} value={option}>{option.label}</ComboboxItem>}</ComboboxList>
        {footer ? <div className="mt-1 border-t border-border pt-1 [&_[data-slot=button]]:w-full [&_[data-slot=button]]:justify-start">{footer}</div> : null}
      </ComboboxContent>
    </Combobox>
  );
}

const NONE = "__none__";

export function SinglePicker({ label, placeholder, options, value, onChange, disabled, icon }: { label: string; placeholder: string; options: Option[]; value: Id | null; onChange: (id: Id | null) => void; disabled?: boolean; icon?: LucideIcon }) {
  const items = [{ value: NONE, label: placeholder }, ...options.map((option) => ({ value: String(option.id), label: option.label }))];
  const current = value === null ? NONE : String(value);
  const choose = (next: string | null) => {
    if (next === null || next === NONE) return onChange(null);
    const match = options.find((option) => String(option.id) === next);
    onChange(match ? match.id : null);
  };
  if (icon) return <ChipSelect label={label} icon={icon} items={items} value={current} onChange={choose} disabled={disabled} empty={value === null} />;
  return (
    <Select items={items} value={current} disabled={disabled} onValueChange={choose}>
      <SelectTrigger aria-label={label} size="sm" className="-ml-2 max-w-full border-transparent bg-transparent px-2 hover:bg-muted">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One choice as a compact chip: the label is the menu's heading, not a second column on the page. */
export function ChipSelect<T extends string>({ label, icon: Icon, items, value, onChange, disabled, empty = false }: { label: string; icon: LucideIcon; items: ReadonlyArray<{ value: T; label: string }>; value: T; onChange: (next: T) => void; disabled?: boolean; empty?: boolean }) {
  return (
    <Select items={items} value={value} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next as T); }}>
      <SelectTrigger aria-label={label} size="sm" className={cn(chipClass, "bg-background hover:bg-muted", empty && "text-muted-foreground")}>
        <Icon className="text-muted-foreground" aria-hidden="true" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="start">
        <SelectGroup>
          <SelectLabel>{label}</SelectLabel>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
