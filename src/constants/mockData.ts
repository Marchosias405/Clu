import type { Student } from "../types";

export const mockStudents: Student[] = [
  {
    id: "aisha-r",
    name: "Aisha R.",
    major: "Computing Science",
    year: "2nd year",
    campus: "Burnaby Campus",
    avatar:
      "https://api.dicebear.com/7.x/personas/png?seed=Aisha&backgroundColor=fce7f3",
    sharedInterests: ["Anime", "Gym", "Coffee"],
    matchLabel: "Top Match",
    sharedCourseNote: "Also took CMPT 225 with you",
    isRecentlyActive: true,
  },
  {
    id: "jordan-t",
    name: "Jordan T.",
    major: "Interactive Arts",
    year: "3rd year",
    campus: "Surrey Campus",
    avatar:
      "https://api.dicebear.com/7.x/personas/png?seed=Jordan&backgroundColor=dbeafe",
    sharedInterests: ["Photography", "Gaming"],
    sharedCourseNote: "Also took IAT 110 with you",
  },
  {
    id: "mei-l",
    name: "Mei L.",
    major: "Computing Science",
    year: "1st year",
    campus: "Burnaby Campus",
    avatar:
      "https://api.dicebear.com/7.x/personas/png?seed=Mei&backgroundColor=fef3c7",
    sharedInterests: ["Coding", "Hiking", "UI Design"],
    activityNote: "Recently active in CMPT Study Group",
    isRecentlyActive: true,
  },
];
