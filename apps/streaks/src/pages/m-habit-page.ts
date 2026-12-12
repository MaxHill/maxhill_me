import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { exact } from "@maxhill/syncdb";
import { checkinKey, getDB, type Checkin, type DB, type Habit } from "../db";
import { addDays, countInWeek, parseDate, today, weekDays, weekStart, weekStreak } from "../week";
import { page } from "../parts/page";
import { habitForm, type HabitInput } from "../parts/habit-form";
import { progress } from "../parts/habit-row";
import { weekStrip } from "../parts/week-strip";
import { goTo, PageCommands } from "../page-commands";

const HISTORY_WEEKS = 12;
const weekLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/**
 * One habit: its recent weeks, its settings, and deleting it.
 * Route: /habits/:key
 */
export class MHabitPage extends MElement {
  static tagName = "m-habit-page";

  private db!: DB;
  private unsubscribe: (() => void) | undefined;
  private habit: Habit | null | undefined;
  private done = new Set<string>();
  private commands = new PageCommands();

  private get habitKey(): string {
    return this.getAttribute("habit-key") ?? "";
  }

  async connectedCallback() {
    this.db = await getDB();
    if (!this.isConnected) {
      return;
    }
    this.unsubscribe = this.db.subscribe(() => void this.load());
    await this.load();
  }

  disconnectedCallback() {
    this.commands.clear();
    this.unsubscribe?.();
  }

  private async load() {
    this.habit = ((await this.db.table("habits").get(this.habitKey)) as Habit | undefined) ?? null;
    const done = new Set<string>();
    const checkins = this.db.table("checkins").index("byHabitId").query(exact(this.habitKey));
    for await (const row of checkins) {
      done.add((row as Checkin).date);
    }
    this.done = done;
    this.render();
  }

  private toggle = async (date: string, done: boolean) => {
    const checkins = this.db.table("checkins");
    const key = checkinKey(this.habitKey, date);
    await (done ? checkins.deleteRow(key) : checkins.setRow(key, { habitId: this.habitKey, date }));
  };

  private save = async ({ name, timesPerWeek }: HabitInput) => {
    const habits = this.db.table("habits");
    await habits.setField(this.habitKey, "name", name);
    await habits.setField(this.habitKey, "timesPerWeek", timesPerWeek);
  };

  private deleteHabit = async () => {
    if (!confirm(`Delete "${this.habit?.name}" and all its check-ins?`)) {
      return;
    }
    const checkins = this.db.table("checkins");
    for (const date of this.done) {
      await checkins.deleteRow(checkinKey(this.habitKey, date));
    }
    await this.db.table("habits").deleteRow(this.habitKey);
    goTo("/");
  };

  private renderHistory(habit: Habit, currentDate: string) {
    const thisWeek = weekStart(currentDate);
    const starts = Array.from({ length: HISTORY_WEEKS }, (_, index) =>
      addDays(thisWeek, -7 * index));
    return html`
      <ol class="history">
        ${starts.map((start) => {
          const count = countInWeek(this.done, start);
          return html`
            <li class="history-week">
              <span class="history-label">${weekLabel.format(parseDate(start))}</span>
              ${weekStrip({
                days: weekDays(start),
                done: this.done,
                today: currentDate,
                onToggle: (date, done) => void this.toggle(date, done),
              })}
              <span class="history-count" ?data-met=${count >= habit.timesPerWeek}>
                ${count}/${habit.timesPerWeek}
              </span>
            </li>
          `;
        })}
      </ol>
    `;
  }

  private renderHabit(habit: Habit) {
    const currentDate = today();
    const count = countInWeek(this.done, weekStart(currentDate));
    return html`
      <section class="section">
        ${progress(count, habit.timesPerWeek,
          weekStreak(this.done, habit.timesPerWeek, currentDate))}
      </section>
      <section class="section">
        <h2>Last ${HISTORY_WEEKS} weeks</h2>
        ${this.renderHistory(habit, currentDate)}
      </section>
      <section class="section">
        <h2>Settings</h2>
        ${habitForm({ habit, submitLabel: "Save", onSubmit: (input) => void this.save(input) })}
      </section>
      <section class="section">
        <button type="button" class="button" data-style="destructive"
          @click=${() => void this.deleteHabit()}>Delete habit</button>
      </section>
    `;
  }

  private render() {
    const back = { href: "/", label: "All habits" };
    if (!this.habit) {
      render(page({ title: "Habit not found", back, content: html`` }), this);
      return;
    }
    const doneToday = this.done.has(today());
    this.commands.set([
      { id: "today", group: this.habit.name, keywords: "check done toggle",
        label: `${doneToday ? "Undo" : "Check off"} today`,
        run: () => void this.toggle(today(), doneToday) },
      { id: "delete", group: this.habit.name, keywords: "remove", label: "Delete habit",
        run: () => void this.deleteHabit() },
    ]);
    render(page({ title: this.habit.name, back, content: this.renderHabit(this.habit) }), this);
  }
}
