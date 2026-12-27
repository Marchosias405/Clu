import { serverNow } from './serverClock';
import { AppState } from "react-native";
import { getAcademicTerms, getMyCourses } from "@/lib/courses";
import type { MyCourse } from "@/types";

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

export async function getCourseList(userId: string): Promise<ListedCourse[]> {
  const [terms, courses] = await Promise.all([getAcademicTerms(), getMyCourses(userId)]);
  const today = campusDay();
  // The full calendar arrives newest first. A term with no enrollments still
  // ends the break. Keep the server's term status intact for access checks.
  const current = terms.find(term => term.startsOn <= today);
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
  const timer = setInterval(check, 60_000);
  const subscription = AppState.addEventListener("change", state => {
    if (state === "active") check();
  });
  return () => {
    clearInterval(timer);
    subscription.remove();
  };
}
