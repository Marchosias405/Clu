import { serverNow, subscribeServerClock } from './serverClock';
import { AppState } from "react-native";
import { getAcademicTerms, getMyCourses } from "@/lib/courses";
import type { AcademicTerm, MyCourse } from "@/types";

export type CourseFilter = "current" | "upcoming" | "previous";
export type ListedCourse = MyCourse & { list: CourseFilter };

// The pilot uses a single SFU calendar, even when the student is travelling.
const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver", year: "numeric", month: "2-digit", day: "2-digit",
});

function campusDay() {
  const parts = calendar.formatToParts(new Date(serverNow()));
  return ["year", "month", "day"].map(type => parts.find(p => p.type === type)?.value).join("-");
}

// The full calendar arrives newest first. A term with no enrollments still
// ends the break. Keep the server's term status intact for access checks.
export function coursePeriods(terms: AcademicTerm[]) {
  const today = campusDay();
  const index = terms.findIndex(term => term.startsOn <= today);
  return {
    today,
    current: terms[index],
    previous: index < 0 ? undefined : terms[index + 1],
    upcoming: index < 0 ? terms.at(-1) : terms[index - 1],
  };
}

export async function getCourseList(userId: string): Promise<ListedCourse[]> {
  const [terms, courses] = await Promise.all([getAcademicTerms(), getMyCourses(userId)]);
  const { today, current } = coursePeriods(terms);
  return courses.flatMap<ListedCourse>(course => {
    if (course.membershipStatus === "left") return [];
    if (course.membershipStatus === "completed") return [{ ...course, list: "previous" }];
    if (course.status === "archived") return course.term.status === "past"
      ? [{ ...course, list: "previous" }] : [];
    const list = course.term.id === current?.id ? "current"
      : course.term.startsOn > today ? "upcoming" : "previous";
    return [{ ...course, list }];
  });
}

// A tab can remain focused across midnight or while the phone is asleep.
export function watchCourseDay(refresh: () => void) {
  let day = campusDay();
  const check = () => {
    const now = campusDay();
    if (now === day) return;
    day = now;
    refresh();
  };
  // Calibration can correct a paused clock after the app has already resumed.
  const unsubscribe = subscribeServerClock(check);
  const timer = setInterval(check, 60_000);
  const subscription = AppState.addEventListener("change", state => {
    if (state === "active") check();
  });
  return () => {
    unsubscribe();
    clearInterval(timer);
    subscription.remove();
  };
}
