import { supabase } from "@/lib/supabase";

export type ReviewCourse = { course_code: string; title: string };
export type ReviewDirectoryPage = { courses: ReviewCourse[]; nextCode: string | null };

const pageSize = 25;
const legacyOwnerTitle = "Your unlisted reviews · Delete only";

export async function searchReviewCourses(query: string, afterCode: string | null): Promise<ReviewDirectoryPage> {
  const args = { p_query: query.trim(), p_after_code: afterCode, p_limit: pageSize + 1 };
  const catalog = await supabase.rpc("search_catalog_review_courses", args);
  // A rolling deployment can temporarily expose only the older directory RPC.
  const legacy = catalog.error?.code === "PGRST202";
  const { data, error } = legacy ? await supabase.rpc("search_review_courses", args) : catalog;
  if (error || !Array.isArray(data)) throw new Error("Course search is unavailable.");
  // Advance over the raw page even when its last entry belongs in the separate owner list.
  const page = (data as ReviewCourse[]).slice(0, pageSize);
  const courses = legacy ? page.filter(course => course.title !== legacyOwnerTitle) : page;
  return { courses, nextCode: data.length > pageSize ? page[pageSize - 1].course_code : null };
}
