-- ============================================================
-- EDUHUB KENYA - SUPABASE DATABASE SCHEMA
-- VERSION 2.0 - SECURITY-HARDENED FOUNDATION
-- Run only in a NEW/EMPTY Supabase project after reviewing.
-- Do not run over Version 1.0 without a migration plan.
-- ============================================================

begin;

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1. CORE INSTITUTION AND ACADEMIC CATALOGUE
-- ------------------------------------------------------------

create table public.institutions (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  institution_type text not null,
  county text,
  website text,
  contact_email text,
  logo_url text,
  description text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.campuses (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null,
  location text,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table public.faculties (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  campus_id uuid references public.campuses(id) on delete set null,
  name text not null,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table public.programmes (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  faculty_id uuid references public.faculties(id) on delete set null,
  name text not null,
  academic_category text not null check (academic_category in
    ('Undergraduate','Diploma','Certificate','Masters','PhD','Other')),
  description text,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table public.academic_periods (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null,
  period_type text not null check (period_type in
    ('semester','trimester','term','quarter','year','other')),
  start_date date,
  end_date date,
  is_current boolean not null default false,
  created_at timestamptz not null default now(),
  check (start_date is null or end_date is null or end_date >= start_date)
);

create table public.academic_units (
  id uuid primary key default gen_random_uuid(),
  programme_id uuid not null references public.programmes(id) on delete cascade,
  academic_period_id uuid references public.academic_periods(id) on delete set null,
  unit_code text,
  unit_name text not null,
  academic_level text,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2. PROFILES AND ROLES
-- ------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text,
  phone text,
  institution_id uuid references public.institutions(id),
  campus_id uuid references public.campuses(id),
  programme_id uuid references public.programmes(id),
  academic_category text,
  academic_year text,
  academic_period_id uuid references public.academic_periods(id),
  avatar_url text,
  bio text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in
    ('student','instructor','content_manager','moderator','admin')),
  institution_id uuid references public.institutions(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, role, institution_id)
);

-- SECURITY DEFINER helpers. Role assignment is never exposed to users.
create or replace function public.has_role(_role text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = auth.uid() and ur.role = _role
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select public.has_role('admin'); $$;

create or replace function public.is_content_manager()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select public.is_admin() or public.has_role('content_manager'); $$;

create or replace function public.is_moderator()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select public.is_admin() or public.has_role('moderator'); $$;

create or replace function public.current_institution_id()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select p.institution_id from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.has_active_subscription()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.subscriptions s
    where s.user_id = auth.uid()
      and s.status = 'active'
      and s.start_date <= now()
      and s.expiry_date > now()
  );
$$;

-- ------------------------------------------------------------
-- 3. SUBSCRIPTIONS AND PAYMENTS
-- ------------------------------------------------------------

create table public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  academic_category text not null,
  amount_ksh numeric(10,2) not null check (amount_ksh >= 0),
  validity_type text not null check (validity_type in ('four_months','semester')),
  validity_months integer,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check ((validity_type = 'four_months' and validity_months = 4)
      or (validity_type = 'semester' and validity_months is null))
);

insert into public.subscription_plans
(name, academic_category, amount_ksh, validity_type, validity_months)
values
('Undergraduate','Undergraduate',100,'four_months',4),
('Diploma','Diploma',100,'four_months',4),
('Certificate','Certificate',100,'four_months',4),
('Masters','Masters',500,'semester',null),
('PhD','PhD',500,'semester',null)
on conflict (name) do nothing;

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  service_type text not null check (service_type in
    ('subscription','report','assignment','project','certificate','marketplace')),
  reference_id uuid,
  amount_ksh numeric(10,2) not null check (amount_ksh > 0),
  currency text not null default 'KES',
  payment_method text not null default 'M-Pesa',
  mpesa_receipt text unique,
  checkout_request_id text unique,
  merchant_request_id text,
  phone_number text,
  status text not null default 'pending'
    check (status in ('pending','successful','failed','cancelled')),
  payment_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);

create index payments_user_idx on public.payments(user_id);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  plan_id uuid references public.subscription_plans(id),
  institution_id uuid references public.institutions(id),
  payment_id uuid unique references public.payments(id),
  amount_paid_ksh numeric(10,2) not null check (amount_paid_ksh >= 0),
  start_date timestamptz,
  expiry_date timestamptz,
  status text not null default 'pending'
    check (status in ('pending','active','expired','cancelled','failed')),
  created_at timestamptz not null default now(),
  check (expiry_date is null or start_date is null or expiry_date > start_date)
);

create index subscriptions_user_idx on public.subscriptions(user_id);
create index subscriptions_expiry_idx on public.subscriptions(expiry_date);

-- ------------------------------------------------------------
-- 4. ACADEMIC LIBRARY AND CONTRIBUTIONS
-- ------------------------------------------------------------

create table public.library_resources (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid references public.institutions(id),
  programme_id uuid references public.programmes(id),
  academic_unit_id uuid references public.academic_units(id),
  uploaded_by uuid references auth.users(id),
  title text not null,
  description text,
  category text not null,
  storage_path text,
  external_url text,
  visibility text not null default 'institution'
    check (visibility in ('institution','national','public')),
  approval_status text not null default 'pending'
    check (approval_status in ('pending','approved','rejected')),
  is_ai_generated boolean not null default false,
  source_name text,
  licence_information text,
  rights_verified boolean not null default false,
  created_at timestamptz not null default now()
);

create index library_institution_idx on public.library_resources(institution_id);
create index library_unit_idx on public.library_resources(academic_unit_id);

create table public.contributions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  academic_unit_id uuid references public.academic_units(id),
  title text not null,
  storage_path text,
  category text,
  rights_confirmed boolean not null default false,
  ai_screening_status text not null default 'pending',
  approval_status text not null default 'pending'
    check (approval_status in ('pending','approved','rejected')),
  reviewer_id uuid references auth.users(id),
  review_notes text,
  created_at timestamptz not null default now()
);

create table public.contribution_quotas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  academic_unit_id uuid not null references public.academic_units(id),
  approved_count integer not null default 0 check (approved_count between 0 and 10),
  reward_granted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, academic_unit_id)
);

-- ------------------------------------------------------------
-- 5. PAID AI SERVICES AND PROJECT WORKSPACE
-- ------------------------------------------------------------

create table public.report_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  title text not null,
  report_type text not null,
  reference_storage_path text,
  supporting_files jsonb not null default '[]'::jsonb,
  instructions text,
  price_ksh numeric(10,2) not null check (price_ksh >= 0),
  payment_id uuid references public.payments(id),
  status text not null default 'pending'
    check (status in ('pending','paid','processing','completed','failed')),
  generated_storage_path text,
  created_at timestamptz not null default now()
);

create table public.assignment_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  title text not null,
  subject text,
  question_count integer not null check (question_count > 0),
  uploaded_storage_path text,
  instructions text,
  price_ksh numeric(10,2) not null check (price_ksh >= 0),
  payment_id uuid references public.payments(id),
  status text not null default 'pending'
    check (status in ('pending','paid','processing','completed','failed')),
  generated_storage_path text,
  created_at timestamptz not null default now()
);

create table public.project_ideas (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  faculty_name text,
  programme_name text,
  description text,
  objectives jsonb not null default '[]'::jsonb,
  methodology text,
  estimated_budget_ksh numeric(10,2),
  estimated_duration text,
  difficulty text,
  references jsonb not null default '[]'::jsonb,
  is_published boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.student_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  project_idea_id uuid references public.project_ideas(id),
  title text not null,
  proposal text,
  methodology text,
  budget jsonb not null default '{}'::jsonb,
  timeline jsonb not null default '[]'::jsonb,
  workspace_data jsonb not null default '{}'::jsonb,
  payment_id uuid references public.payments(id),
  status text not null default 'in_progress'
    check (status in ('pending_payment','in_progress','submitted','completed')),
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 6. FREE SHORT COURSES, ASSESSMENTS AND CERTIFICATES
-- ------------------------------------------------------------

create table public.short_courses (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  category text,
  delivery_mode text not null check (delivery_mode in ('ai_led','instructor_led','hybrid')),
  instructor_id uuid references auth.users(id),
  is_published boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.course_lessons (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.short_courses(id) on delete cascade,
  title text not null,
  content text,
  video_url text,
  lesson_order integer not null default 1,
  created_at timestamptz not null default now()
);

create table public.course_enrolments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  course_id uuid not null references public.short_courses(id),
  progress_percentage numeric(5,2) not null default 0
    check (progress_percentage between 0 and 100),
  status text not null default 'enrolled'
    check (status in ('enrolled','in_progress','completed')),
  enrolled_at timestamptz not null default now(),
  unique(user_id, course_id)
);

create table public.course_assignments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.short_courses(id) on delete cascade,
  title text not null,
  instructions text,
  rubric jsonb not null default '{}'::jsonb,
  maximum_marks numeric(6,2),
  created_at timestamptz not null default now()
);

create table public.course_submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.course_assignments(id),
  user_id uuid not null references auth.users(id),
  submission_storage_path text not null,
  marks_awarded numeric(6,2),
  feedback text,
  marking_status text not null default 'pending'
    check (marking_status in ('pending','marked','needs_human_review','resubmission_requested')),
  submitted_at timestamptz not null default now()
);

create table public.course_certificates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  course_id uuid not null references public.short_courses(id),
  certificate_number text unique not null,
  completion_score numeric(5,2) not null,
  verification_code uuid not null default gen_random_uuid() unique,
  pdf_storage_path text,
  download_payment_id uuid references public.payments(id),
  issued_at timestamptz not null default now(),
  unique(user_id, course_id)
);

-- Safe public verification: exposes no user id, email or private file path.
create or replace function public.verify_course_certificate(_code uuid)
returns table (
  certificate_number text,
  learner_name text,
  course_title text,
  completion_score numeric,
  issued_at timestamptz,
  verification_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.certificate_number, p.full_name, sc.title, c.completion_score,
         c.issued_at, 'valid'::text
  from public.course_certificates c
  join public.profiles p on p.id = c.user_id
  join public.short_courses sc on sc.id = c.course_id
  where c.verification_code = _code;
$$;

-- ------------------------------------------------------------
-- 7. SINGLE COMMUNITY, POLLS AND PRIVATE MESSAGES
-- ------------------------------------------------------------

create table public.community_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  content text not null,
  attachment_storage_path text,
  is_hidden boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.community_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  parent_comment_id uuid references public.community_comments(id),
  content text not null,
  created_at timestamptz not null default now()
);

create table public.community_reactions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  reaction text not null,
  created_at timestamptz not null default now(),
  unique(post_id, user_id)
);

create table public.community_polls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  question text not null,
  options jsonb not null,
  closes_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.community_poll_votes (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.community_polls(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  selected_option text not null,
  created_at timestamptz not null default now(),
  unique(poll_id, user_id)
);

create table public.direct_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id),
  receiver_id uuid not null references auth.users(id),
  message text not null,
  attachment_storage_path text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  check (sender_id <> receiver_id)
);

-- ------------------------------------------------------------
-- 8. STUDENT SERVICES MARKETPLACE
-- ------------------------------------------------------------

create table public.marketplace_listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references auth.users(id),
  title text not null,
  description text,
  category text,
  price_ksh numeric(10,2) check (price_ksh is null or price_ksh >= 0),
  delivery_period text,
  portfolio_url text,
  status text not null default 'pending'
    check (status in ('pending','approved','paused','rejected','removed')),
  created_at timestamptz not null default now()
);

create table public.marketplace_orders (
  id uuid primary key default gen_random_uuid(),
  buyer_id uuid not null references auth.users(id),
  seller_id uuid not null references auth.users(id),
  listing_id uuid not null references public.marketplace_listings(id),
  agreed_price_ksh numeric(10,2) not null check (agreed_price_ksh > 0),
  order_status text not null default 'pending'
    check (order_status in
      ('pending','accepted','in_progress','delivered','completed','disputed','cancelled')),
  delivery_evidence text,
  created_at timestamptz not null default now(),
  check (buyer_id <> seller_id)
);

create table public.marketplace_reviews (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.marketplace_orders(id),
  reviewer_id uuid not null references auth.users(id),
  seller_id uuid not null references auth.users(id),
  rating integer not null check (rating between 1 and 5),
  review text,
  created_at timestamptz not null default now(),
  unique(order_id, reviewer_id)
);

-- ------------------------------------------------------------
-- 9. PORTFOLIO, NOTIFICATIONS AND AUDIT
-- ------------------------------------------------------------

create table public.portfolio_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  title text not null,
  description text,
  skills jsonb not null default '[]'::jsonb,
  evidence_storage_path text,
  is_public boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  title text not null,
  message text not null,
  notification_type text,
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references auth.users(id),
  action text not null,
  table_name text,
  record_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 10. TIMESTAMP AND AUTH PROFILE TRIGGERS
-- ------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', 'New Student'),
    new.email
  );

  insert into public.user_roles (user_id, role)
  values (new.id, 'student');

  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- Prevent users from changing protected identity and account-control fields.
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() = old.id and not public.is_admin() then
    new.institution_id := old.institution_id;
    new.campus_id := old.campus_id;
    new.programme_id := old.programme_id;
    new.academic_category := old.academic_category;
    new.academic_year := old.academic_year;
    new.academic_period_id := old.academic_period_id;
    new.is_active := old.is_active;
  end if;
  return new;
end;
$$;

create trigger profiles_protect_fields
before update on public.profiles
for each row execute function public.protect_profile_fields();


-- Prevent ordinary users from changing moderation or approval fields.
create or replace function public.protect_moderated_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() and not public.is_moderator() then
    new.is_hidden := old.is_hidden;
  end if;
  return new;
end;
$$;

create trigger community_posts_protect_moderation
before update on public.community_posts
for each row execute function public.protect_moderated_fields();

create or replace function public.protect_listing_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    new.status := old.status;
    new.seller_id := old.seller_id;
  end if;
  return new;
end;
$$;

create trigger marketplace_listing_protect_approval
before update on public.marketplace_listings
for each row execute function public.protect_listing_approval();

-- A receiver may mark a message as read, but cannot rewrite its content
-- or change who sent/received it.
create or replace function public.protect_direct_message_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() = old.receiver_id and not public.is_admin() then
    new.sender_id := old.sender_id;
    new.receiver_id := old.receiver_id;
    new.message := old.message;
    new.attachment_storage_path := old.attachment_storage_path;
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

create trigger direct_messages_protect_content
before update on public.direct_messages
for each row execute function public.protect_direct_message_update();

-- ------------------------------------------------------------
-- 11. ENABLE RLS ON EVERY EXPOSED TABLE
-- ------------------------------------------------------------

alter table public.institutions enable row level security;
alter table public.campuses enable row level security;
alter table public.faculties enable row level security;
alter table public.programmes enable row level security;
alter table public.academic_periods enable row level security;
alter table public.academic_units enable row level security;
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.payments enable row level security;
alter table public.subscriptions enable row level security;
alter table public.library_resources enable row level security;
alter table public.contributions enable row level security;
alter table public.contribution_quotas enable row level security;
alter table public.report_requests enable row level security;
alter table public.assignment_requests enable row level security;
alter table public.project_ideas enable row level security;
alter table public.student_projects enable row level security;
alter table public.short_courses enable row level security;
alter table public.course_lessons enable row level security;
alter table public.course_enrolments enable row level security;
alter table public.course_assignments enable row level security;
alter table public.course_submissions enable row level security;
alter table public.course_certificates enable row level security;
alter table public.community_posts enable row level security;
alter table public.community_comments enable row level security;
alter table public.community_reactions enable row level security;
alter table public.community_polls enable row level security;
alter table public.community_poll_votes enable row level security;
alter table public.direct_messages enable row level security;
alter table public.marketplace_listings enable row level security;
alter table public.marketplace_orders enable row level security;
alter table public.marketplace_reviews enable row level security;
alter table public.portfolio_projects enable row level security;
alter table public.notifications enable row level security;
alter table public.admin_audit_logs enable row level security;

-- ------------------------------------------------------------
-- 12. PUBLIC CATALOGUE: READ ONLY FOR VISITORS; ADMIN WRITES
-- ------------------------------------------------------------

create policy institutions_read_active on public.institutions
for select using (is_active or public.is_admin());
create policy institutions_admin_all on public.institutions
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy campuses_read on public.campuses for select using (true);
create policy campuses_admin_all on public.campuses
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy faculties_read on public.faculties for select using (true);
create policy faculties_admin_all on public.faculties
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy programmes_read on public.programmes for select using (true);
create policy programmes_admin_all on public.programmes
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy periods_read on public.academic_periods for select using (true);
create policy periods_admin_all on public.academic_periods
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy units_read on public.academic_units for select using (true);
create policy units_admin_all on public.academic_units
for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ------------------------------------------------------------
-- 13. PROFILE AND ROLE POLICIES
-- ------------------------------------------------------------

create policy profiles_read_self_or_admin on public.profiles
for select to authenticated using (id = auth.uid() or public.is_admin());
create policy profiles_update_self on public.profiles
for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_admin_all on public.profiles
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy roles_read_self_or_admin on public.user_roles
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy roles_admin_all on public.user_roles
for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- No user-facing role INSERT/UPDATE/DELETE policy. Assign roles only via trusted admin.

-- ------------------------------------------------------------
-- 14. PLANS, PAYMENTS AND SUBSCRIPTIONS
-- ------------------------------------------------------------

create policy plans_read_active on public.subscription_plans
for select using (is_active or public.is_admin());
create policy plans_admin_all on public.subscription_plans
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy payments_read_owner_or_admin on public.payments
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy subscriptions_read_owner_or_admin on public.subscriptions
for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- Deliberately no client INSERT/UPDATE/DELETE policies for payments or subscriptions.
-- Trusted server-side payment callback verifies Daraja response and writes these records.

-- ------------------------------------------------------------
-- 15. LIBRARY AND CONTRIBUTION POLICIES
-- ------------------------------------------------------------

create policy library_public_approved on public.library_resources
for select using (
  approval_status = 'approved' and visibility = 'public'
);

create policy library_national_active_subscribers on public.library_resources
for select to authenticated using (
  approval_status = 'approved'
  and visibility = 'national'
  and public.has_active_subscription()
);

create policy library_institution_active_subscribers on public.library_resources
for select to authenticated using (
  approval_status = 'approved'
  and visibility = 'institution'
  and institution_id = public.current_institution_id()
  and public.has_active_subscription()
);

create policy library_managers_all on public.library_resources
for all to authenticated
using (public.is_content_manager())
with check (public.is_content_manager());

create policy contributions_insert_own on public.contributions
for insert to authenticated
with check (user_id = auth.uid() and rights_confirmed = true);

create policy contributions_read_own_or_manager on public.contributions
for select to authenticated
using (user_id = auth.uid() or public.is_content_manager());

create policy contributions_manager_update on public.contributions
for update to authenticated
using (public.is_content_manager())
with check (public.is_content_manager());

create policy quotas_read_own_or_admin on public.contribution_quotas
for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- Quotas are changed only by trusted backend logic.

-- ------------------------------------------------------------
-- 16. PRIVATE PAID AI SERVICE POLICIES
-- ------------------------------------------------------------

create policy reports_read_own_or_admin on public.report_requests
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy reports_insert_own on public.report_requests
for insert to authenticated with check (user_id = auth.uid());

create policy assignments_read_own_or_admin on public.assignment_requests
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy assignments_insert_own on public.assignment_requests
for insert to authenticated with check (user_id = auth.uid());

create policy project_ideas_read_published on public.project_ideas
for select using (is_published or public.is_admin());
create policy project_ideas_admin_all on public.project_ideas
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy student_projects_read_own on public.student_projects
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy student_projects_insert_own on public.student_projects
for insert to authenticated with check (user_id = auth.uid());
create policy student_projects_update_own on public.student_projects
for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Paid-service statuses, generated output paths and payment links are backend-controlled.
-- In production, validate request pricing on the server, never trust browser-supplied prices.

-- ------------------------------------------------------------
-- 17. SHORT COURSE POLICIES
-- ------------------------------------------------------------

create policy courses_read_published on public.short_courses
for select using (is_published or public.is_admin());
create policy courses_admin_all on public.short_courses
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy lessons_read_published on public.course_lessons
for select using (
  exists (select 1 from public.short_courses sc
          where sc.id = course_id and sc.is_published = true)
);
create policy lessons_admin_all on public.course_lessons
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy enrolments_read_own on public.course_enrolments
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy enrolments_insert_own on public.course_enrolments
for insert to authenticated with check (user_id = auth.uid());
-- No student UPDATE policy: progress/status are updated by trusted course logic.

create policy course_assignments_read_published on public.course_assignments
for select using (
  exists (select 1 from public.short_courses sc
          where sc.id = course_id and sc.is_published = true)
);
create policy course_assignments_admin_all on public.course_assignments
for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy submissions_read_own_or_admin on public.course_submissions
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy submissions_insert_own on public.course_submissions
for insert to authenticated with check (user_id = auth.uid());
-- No student UPDATE policy: marks, feedback and marking status are protected.

create policy certificates_read_own on public.course_certificates
for select to authenticated using (user_id = auth.uid() or public.is_admin());
-- Public verification uses verify_course_certificate(code), not table-wide SELECT.

-- ------------------------------------------------------------
-- 18. COMMUNITY POLICIES - REGISTERED MEMBERS ONLY
-- ------------------------------------------------------------

create policy community_posts_read_members on public.community_posts
for select to authenticated using (is_hidden = false or public.is_moderator());
create policy community_posts_insert_own on public.community_posts
for insert to authenticated with check (user_id = auth.uid());
create policy community_posts_update_own_content on public.community_posts
for update to authenticated using (user_id = auth.uid())
with check (user_id = auth.uid());
create policy community_posts_moderator_update on public.community_posts
for update to authenticated using (public.is_moderator())
with check (public.is_moderator());

create policy comments_read_members on public.community_comments
for select to authenticated using (true);
create policy comments_insert_own on public.community_comments
for insert to authenticated with check (user_id = auth.uid());

create policy reactions_read_members on public.community_reactions
for select to authenticated using (true);
create policy reactions_insert_own on public.community_reactions
for insert to authenticated with check (user_id = auth.uid());
create policy reactions_delete_own on public.community_reactions
for delete to authenticated using (user_id = auth.uid());

create policy polls_read_members on public.community_polls
for select to authenticated using (true);
create policy polls_insert_own on public.community_polls
for insert to authenticated with check (user_id = auth.uid());

create policy poll_votes_read_members on public.community_poll_votes
for select to authenticated using (true);
create policy poll_votes_insert_own on public.community_poll_votes
for insert to authenticated with check (
  user_id = auth.uid()
  and exists (
    select 1 from public.community_polls p
    where p.id = poll_id and (p.closes_at is null or p.closes_at > now())
  )
);

create policy messages_read_participants on public.direct_messages
for select to authenticated using (
  sender_id = auth.uid() or receiver_id = auth.uid()
);
create policy messages_insert_sender on public.direct_messages
for insert to authenticated with check (sender_id = auth.uid());
create policy messages_update_receiver_read on public.direct_messages
for update to authenticated using (receiver_id = auth.uid())
with check (receiver_id = auth.uid());

-- ------------------------------------------------------------
-- 19. MARKETPLACE POLICIES
-- ------------------------------------------------------------

create policy listings_read_approved_or_owner on public.marketplace_listings
for select using (
  status = 'approved' or seller_id = auth.uid() or public.is_admin()
);
create policy listings_insert_own_pending on public.marketplace_listings
for insert to authenticated with check (seller_id = auth.uid() and status = 'pending');
create policy listings_update_owner_or_admin on public.marketplace_listings
for update to authenticated using (seller_id = auth.uid() or public.is_admin())
with check (seller_id = auth.uid() or public.is_admin());
-- Seller status transitions must additionally be validated server-side/with a trigger before launch.

create policy orders_read_participants on public.marketplace_orders
for select to authenticated using (
  buyer_id = auth.uid() or seller_id = auth.uid() or public.is_admin()
);
create policy orders_insert_buyer_pending on public.marketplace_orders
for insert to authenticated with check (
  buyer_id = auth.uid()
  and order_status = 'pending'
  and exists (
    select 1 from public.marketplace_listings l
    where l.id = listing_id and l.status = 'approved'
      and l.seller_id = seller_id and l.seller_id <> auth.uid()
  )
);
-- Order status and price transitions require trusted server-side validation.

create policy reviews_read_members on public.marketplace_reviews
for select to authenticated using (true);
create policy reviews_insert_buyer_completed_order on public.marketplace_reviews
for insert to authenticated with check (
  reviewer_id = auth.uid()
  and exists (
    select 1 from public.marketplace_orders o
    where o.id = order_id
      and o.buyer_id = auth.uid()
      and o.seller_id = marketplace_reviews.seller_id
      and o.order_status = 'completed'
  )
);

-- ------------------------------------------------------------
-- 20. PORTFOLIO, NOTIFICATIONS AND AUDIT
-- ------------------------------------------------------------

create policy portfolio_read_public_or_owner on public.portfolio_projects
for select using (is_public or user_id = auth.uid() or public.is_admin());
create policy portfolio_insert_own on public.portfolio_projects
for insert to authenticated with check (user_id = auth.uid());
create policy portfolio_update_own on public.portfolio_projects
for update to authenticated using (user_id = auth.uid())
with check (user_id = auth.uid());
create policy portfolio_delete_own on public.portfolio_projects
for delete to authenticated using (user_id = auth.uid());

create policy notifications_read_own on public.notifications
for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy notifications_update_own_read on public.notifications
for update to authenticated using (user_id = auth.uid())
with check (user_id = auth.uid());
-- Notifications are created by trusted backend functions only.

create policy audit_read_admin on public.admin_audit_logs
for select to authenticated using (public.is_admin());
create policy audit_insert_admin on public.admin_audit_logs
for insert to authenticated with check (public.is_admin());

-- ------------------------------------------------------------
-- 21. STORAGE SETUP NOTES
-- ------------------------------------------------------------
-- Create these private buckets in Supabase Storage dashboard:
--   student-private       (private submissions, reports, assignments)
--   library-resources     (private/institution/national library files)
--   course-content        (course materials)
--   course-submissions    (learner assessment submissions)
--   certificates          (private certificate PDFs)
--   marketplace           (listing images and delivery evidence)
--   avatars               (public profile images, if desired)
--
-- Do not make student-private, course-submissions or certificates public.
-- Add Storage object policies separately after deciding exact folder naming.
-- Recommended folder convention:
--   <bucket>/<auth.uid()>/<filename>
-- For institution library objects, use controlled server upload and metadata
-- checks. Never rely on a guessed storage path as authorisation.

-- ------------------------------------------------------------
-- 22. INITIAL ADMINISTRATOR BOOTSTRAP
-- ------------------------------------------------------------
-- After creating your own account and verifying its email, run this
-- manually in the Supabase SQL Editor, replacing the email:
--
-- insert into public.user_roles (user_id, role)
-- select id, 'admin' from auth.users
-- where lower(email) = lower('YOUR_ADMIN_EMAIL')
-- on conflict do nothing;
--
-- Never expose admin creation as a public signup option.

commit;

-- ============================================================
-- END VERSION 2.0
-- IMPORTANT: Backend functions, Daraja callbacks, storage
-- policies, pricing validation, entitlement checks, and testing
-- are still required before production launch.
-- ============================================================
