// P553: Kid Home row types, moved as-is from page.tsx so its sections can live in their own files.

export type KidLogRow = { day: string; book_id: string; pages: number };

export type KidProgressRow = {
  book_id: string;
  slug: string;
  title: string;
  max_location: number;
  total_locations: number;
};

export type KidRewardRow = {
  id: string;
  face_value: string;
  status: string;
  criteria_type: string;
  scope: string;
  cost_cents: number | null;
  reward_type: string | null;
  book_id: string | null;
  pages: number | null;
  days: number | null;
  mode: string | null;
  pages_at_create: number | null;
  created_at: string | null;
  unlocked_at: string | null;
  kid_hidden_at: string | null;
  title: string | null;
  slug: string | null;
  code: string | null;
  release_status: string | null;
};

export type KidAssignmentRow = {
  class_id: string;
  class_name: string;
  title: string;
  criteria_type: string;
  pages: number | null;
  due_date: string | null;
  book_title: string;
  slug: string;
  price_cents: number;
  drm_required: boolean;
  license_status: string;
  owned: boolean;
  max_location: number;
  total_locations: number;
};

export type KidRow = {
  id: string;
  display_name: string;
  can_self_purchase: boolean;
  can_browse_adult: boolean;
  age: number | null;
  daily_goal_pages: number;
  show_reward_codes: boolean;
  household_id: string | null;
  username: string | null;
  avatar: string | null;
  linked_at: string | null;
  recently_linked: boolean;
};

export type KidClassStatus = { id: string; name: string; status: "overdue" | "done" | "open"; overdue: number; assignments: number };
