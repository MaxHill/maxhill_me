import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { checkinKey, getDB, type Checkin, type DB, type Habit } from "../db";
import { addDays, countInWeek, parseDate, today, weekDays, weekStart, weekStreak } from "../week";
import { page } from "../parts/page";
import { habitForm, type HabitInput } from "../parts/habit-form";
import { habitRow } from "../parts/habit-row";
import { goTo, PageCommands } from "../page-commands";

const weekLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/**
 * Every habit with the days of one week to check off.
 * Route: /
 */
export class MHabitsPage extends MElement {
  static tagName = "m-habits-page";

  private db!: DB;
  private unsubscribe: (() => void) | undefined;
  private habits: Habit[] = [];
  private doneByHabit = new Map<string, Set<string>>();
  /** 0 is the current week, -1 the one before. */
  private weekOffset = 0;
  private dialog = createRef<HTMLDialogElement>();
  private commands = new PageCommands();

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
    const habits: Habit[] = [];
    for await (const row of this.db.table("habits").index("byCreatedAt").query()) {
      habits.push(row as Habit);
    }
    const doneByHabit = new Map<string, Set<string>>();
    for await (const row of this.db.table("checkins").query()) {
      const checkin = row as Checkin;
      const dates = doneByHabit.get(checkin.habitId) ?? new Set();
      doneByHabit.set(checkin.habitId, dates.add(checkin.date));
    }
    this.habits = habits;
    this.doneByHabit = doneByHabit;
    this.render();
  }

  private toggle = async (habitId: string, date: string, done: boolean) => {
    const checkins = this.db.table("checkins");
    const key = checkinKey(habitId, date);
    await (done ? checkins.deleteRow(key) : checkins.setRow(key, { habitId, date }));
  };

  private create = async ({ name, timesPerWeek }: HabitInput) => {
    const _key = crypto.randomUUID();
    await this.db.table("habits").setRow(_key, {
      name,
      timesPerWeek,
      createdAt: new Date().toISOString(),
    });
    this.dialog.value?.close();
  };

  private openDialog = () => {
    this.dialog.value?.querySelector("form")?.reset();
    this.dialog.value?.showModal();
  };

  private showWeek(offset: number) {
    this.weekOffset = offset;
    this.render();
  }

  private renderWeekNavigation(start: string) {
    const label =
      this.weekOffset === 0 ? "This week" : `Week of ${weekLabel.format(parseDate(start))}`;
    return html`
      <div class="week-navigation">
        <button type="button" class="button" data-variant="secondary" data-size="compact"
          aria-label="Previous week" @click=${() => this.showWeek(this.weekOffset - 1)}>‹</button>
        <button type="button" class="week-label" ?disabled=${this.weekOffset === 0}
          @click=${() => this.showWeek(0)}>${label}</button>
        <button type="button" class="button" data-variant="secondary" data-size="compact"
          aria-label="Next week" ?disabled=${this.weekOffset === 0}
          @click=${() => this.showWeek(this.weekOffset + 1)}>›</button>
      </div>
    `;
  }

  private renderHabits() {
    const currentDate = today();
    const start = addDays(weekStart(currentDate), this.weekOffset * 7);
    const days = weekDays(start);
    if (this.habits.length === 0) {
      return html`
        <m-empty-state title="$ streaks --list"
          message="No habits yet. Add one and choose how many days a week to do it.">
          <button slot="action" type="button" class="button"
            @click=${this.openDialog}>New habit</button>
        </m-empty-state>
      `;
    }
    return html`
      ${this.renderWeekNavigation(start)}
      <ul class="habit-list">
        ${this.habits.map((habit) => {
          const done = this.doneByHabit.get(habit._key) ?? new Set<string>();
          return habitRow({
            habit,
            days,
            done,
            today: currentDate,
            count: countInWeek(done, start),
            streak: weekStreak(done, habit.timesPerWeek, currentDate),
            onToggle: (date, isDone) => void this.toggle(habit._key, date, isDone),
          });
        })}
      </ul>
    `;
  }

  private setCommands() {
    const currentDate = today();
    this.commands.set([
      { id: "new-habit", label: "New habit", group: "Habits", keywords: "add create",
        run: this.openDialog },
      ...this.habits.flatMap((habit) => {
        const done = this.doneByHabit.get(habit._key)?.has(currentDate) ?? false;
        return [
          { id: `today-${habit._key}`, group: "Today", keywords: "check done toggle",
            label: `${done ? "Undo" : "Check off"} ${habit.name}`,
            run: () => void this.toggle(habit._key, currentDate, done) },
          { id: `open-${habit._key}`, group: "Habits", keywords: "history settings",
            label: `Open ${habit.name}`, run: () => goTo(`/habits/${habit._key}`) },
        ];
      }),
      { id: "previous-week", label: "Previous week", group: "Week", keywords: "back earlier",
        run: () => this.showWeek(this.weekOffset - 1) },
      ...(this.weekOffset < 0
        ? [{ id: "this-week", label: "This week", group: "Week", keywords: "today current",
          run: () => this.showWeek(0) }]
        : []),
    ]);
  }

  private render() {
    this.setCommands();
    const form = habitForm({
      submitLabel: "Add habit",
      onSubmit: (input) => void this.create(input),
      onCancel: () => this.dialog.value?.close(),
    });
    render(
      page({
        title: "Habits",
        actions: html`<button type="button" class="button"
          @click=${this.openDialog}>New habit</button>`,
        content: html`
          ${this.renderHabits()}
          <dialog ${reference(this.dialog)} class="dialog">
            <h2>New habit</h2>
            ${form}
          </dialog>
        `,
      }),
      this,
    );
  }
}
