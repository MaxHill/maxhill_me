import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { getDB, type Checkin, type DB, type Habit } from "../db";
import {
  addDays,
  countByDate,
  countInWeek,
  parseDate,
  today,
  weekDays,
  weekStart,
  weekStreak,
} from "../week";
import { page } from "../parts/page";
import { habitForm, type HabitInput } from "../parts/habit-form";
import { habitRow } from "../parts/habit-row";
import { celebrate } from "../parts/celebrate";
import { undoToast } from "../parts/undo-toast";
import { goTo, PageCommands } from "../page-commands";

const TOAST_MS = 4_000;
const weekLabel = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/**
 * Every habit with the days of one week to register.
 * Route: /
 */
export class MHabitsPage extends MElement {
  static tagName = "m-habits-page";

  private db!: DB;
  private unsubscribe: (() => void) | undefined;
  private habits: Habit[] = [];
  /** Each habit's registrations, oldest first. */
  private checkinsByHabit = new Map<string, Checkin[]>();
  /** 0 is the current week, -1 the one before. */
  private weekOffset = 0;
  private toast: { message: string; onUndo: () => void } | undefined;
  private toastTimer: number | undefined;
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
    clearTimeout(this.toastTimer);
  }

  private async load() {
    const habits: Habit[] = [];
    for await (const row of this.db.table("habits").index("byCreatedAt").query()) {
      habits.push(row as Habit);
    }
    const checkinsByHabit = new Map<string, Checkin[]>();
    for await (const row of this.db.table("checkins").query()) {
      const checkin = row as Checkin;
      checkinsByHabit.set(checkin.habitId, [
        ...(checkinsByHabit.get(checkin.habitId) ?? []),
        checkin,
      ]);
    }
    for (const checkins of checkinsByHabit.values()) {
      checkins.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
    }
    this.habits = habits;
    this.checkinsByHabit = checkinsByHabit;
    this.render();
  }

  private dates(habit: Habit): string[] {
    return (this.checkinsByHabit.get(habit._key) ?? []).map((checkin) => checkin.date);
  }

  private register = async (habit: Habit, date: string, button?: HTMLElement) => {
    const before = countInWeek(this.dates(habit), weekStart(date));
    const goalMet = before < habit.timesPerWeek && before + 1 >= habit.timesPerWeek;
    if (button) {
      celebrate(button, { step: before + 1, goalMet });
    }
    const key = crypto.randomUUID();
    await this.db.table("checkins").setRow(key, {
      habitId: habit._key,
      date,
      createdAt: new Date().toISOString(),
    });
    this.showToast(
      goalMet
        ? `${habit.name}: weekly goal met!`
        : `${habit.name}: ${before + 1}/${habit.timesPerWeek}`,
      () => void this.db.table("checkins").deleteRow(key),
    );
  };

  /** Remove the latest registration of `habit` on `date`. */
  private unregister = async (habit: Habit, date: string) => {
    const latest = (this.checkinsByHabit.get(habit._key) ?? [])
      .filter((checkin) => checkin.date === date)
      .at(-1);
    if (latest) {
      await this.db.table("checkins").deleteRow(latest._key);
    }
  };

  private showToast(message: string, undo: () => void) {
    clearTimeout(this.toastTimer);
    this.toast = { message, onUndo: () => { undo(); this.hideToast(); } };
    this.toastTimer = window.setTimeout(() => this.hideToast(), TOAST_MS);
    this.render();
  }

  private hideToast() {
    clearTimeout(this.toastTimer);
    this.toast = undefined;
    this.render();
  }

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
          message="No habits yet. Add one and choose how many times a week to do it.">
          <button slot="action" type="button" class="button"
            @click=${this.openDialog}>New habit</button>
        </m-empty-state>
      `;
    }
    return html`
      ${this.renderWeekNavigation(start)}
      <ul class="habit-list">
        ${this.habits.map((habit) => {
          const dates = this.dates(habit);
          return habitRow({
            habit,
            days,
            counts: countByDate(dates),
            today: currentDate,
            count: countInWeek(dates, start),
            streak: weekStreak(dates, habit.timesPerWeek, currentDate),
            onAdd: (date, button) => void this.register(habit, date, button),
            onRemove: (date) => void this.unregister(habit, date),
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
      ...this.habits.flatMap((habit) => [
        { id: `today-${habit._key}`, group: "Today", keywords: "register done check",
          label: `Add ${habit.name} today`,
          run: () => void this.register(habit, currentDate, this.querySelector<HTMLElement>(
            `[data-habit="${habit._key}"] .day[data-today]`) ?? undefined) },
        { id: `open-${habit._key}`, group: "Habits", keywords: "history settings",
          label: `Open ${habit.name}`, run: () => goTo(`/habits/${habit._key}`) },
      ]),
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
          ${undoToast(this.toast)}
        `,
      }),
      this,
    );
  }
}
