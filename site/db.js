// All backend access goes through this module.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const isConfigured =
  SUPABASE_URL.startsWith("https://") && !SUPABASE_URL.includes("YOUR-PROJECT") && !SUPABASE_ANON_KEY.startsWith("YOUR-");

const sb = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

export async function getUser() {
  const { data, error } = await sb.auth.getSession();
  if (error) throw error;
  return data.session?.user ?? null;
}

export async function signIn(email, password) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data.user;
}

export async function signOut() {
  await sb.auth.signOut();
}

// PostgREST returns at most 1000 rows per request, so page through the table.
async function selectAll(table, orderBy) {
  const pageSize = 1000;
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await sb.from(table).select("*").order(orderBy).range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export const loadQuestions = () => selectAll("questions", "id");
export const loadExams = () => selectAll("exams", "finished_at");

// The row id is generated client-side, so retrying after a lost response can't create duplicates.
export async function saveExam(row) {
  const { error } = await sb.from("exams").insert(row);
  if (error && error.code !== "23505") throw error; // 23505 = already saved
  return row;
}
