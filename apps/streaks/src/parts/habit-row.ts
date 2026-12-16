import { html, type TemplateResult } from "lit-html";
import type { Habit } from "../db";
import { weekStrip } from "./week-strip";
import { dragHandle } from "./drag-handle";

/** How many times this week against the target, and the streak in weeks. */
export function progress(count: number, timesPerWeek: number, streak: number): TemplateResult {
  return html`
    <span class="progress" ?data-met=${count >= timesPerWeek}>
      <span class="progress-count">${count}/${timesPerWeek}</span>
      <span class="progress-streak">${streak} ${streak === 1 ? "week" : "weeks"} streak</span>
    </span>
  `;
}

/** A habit on the overview: its name, progress, and the days of one week. */
export function habitRow(options: {
  habit: Habit;
  /** Place in the list, from 1. */
  number: number;
  days: string[];
  counts: ReadonlyMap<string, number>;
  today: string;
  count: number;
  streak: number;
  onAdd: (date: string, button: HTMLElement) => void;
  onRemove: (date: string) => void;
  onMove: (offset: number) => void;
}): TemplateResult {
  const { habit, number, days, counts, today, count, streak, onAdd, onRemove, onMove } = options;
  return html`
    <li class="habit-row" data-habit=${habit._key}>
      <div class="habit-row-header">
        ${dragHandle({ label: habit.name, onMove })}
        <span class="habit-number" aria-hidden="true">${String(number).padStart(2, "0")}</span>
        <a class="habit-name" href="/habits/${habit._key}">${habit.name}</a>
        ${progress(count, habit.timesPerWeek, streak)}
      </div>
      ${weekStrip({ days, counts, today, onAdd, onRemove })}
    </li>
  `;
}
