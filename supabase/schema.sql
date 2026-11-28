-- =====================================================
-- EDUHUB KENYA
-- SUPABASE DATABASE STRUCTURE
-- VERSION 1.0
-- =====================================================

create extension if not exists pgcrypto;

-- =====================================================
-- 1. INSTITUTIONS
-- =====================================================

create table public.institutions (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    institution_type text not null,
    county text,
    website text,
    email text,
    logo_url text,
    description text,
    is_active boolean default true,
    created_at timestamptz default now()
);

create table public.campuses (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid references public.institutions(id) on delete cascade,
    name text not null,
    location text,
    created_at timestamptz default now()
);

create table public.faculties (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid references public.institutions(id) on delete cascade,
    campus_id uuid references public.campuses(id) on delete set null,
    name text not null,
    created_at timestamptz default now()
);

create table public.programmes (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid references public.institutions(id) on delete cascade,
    faculty_id uuid references public.faculties(id) on delete set null,
    name text not null,
    academic_category text not null,
    description text,
    created_at timestamptz default now()
);

create table public.academic_periods (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid references public.institutions(id) on delete cascade,
    name text not null,
    period_type text not null,
    start_date date,
    end_date date,
    is_current boolean default false,
    created_at timestamptz default now()
);

create table public.academic_units (
    id uuid primary key default gen_random_uuid(),
    programme_id uuid references public.programmes(id) on delete cascade,
    academic_period_id uuid references public.academic_periods(id) on delete set null,
    unit_code text,
    unit_name text not null,
    academic_level text,
    created_at timestamptz default now()
);


-- =====================================================
-- 2. USER PROFILES AND ROLES
-- =====================================================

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
    is_active boolean default true,
    created_at timestamptz default now(),
    updated_at timestamptz default now()
);

create table public.user_roles (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id) on delete cascade,
    role text not null check (
        role in (
            'student',
            'instructor',
            'content_manager',
            'moderator',
            'admin'
        )
    ),
    institution_id uuid references public.institutions(id),
    created_at timestamptz default now(),
    unique(user_id, role, institution_id)
);


-- =====================================================
-- 3. SUBSCRIPTION PLANS
-- =====================================================

create table public.subscription_plans (
    id uuid primary key default gen_random_uuid(),
    name text not null unique,
    academic_category text not null,
    amount_ksh numeric(10,2) not null,
    validity_type text not null,
    validity_months integer,
    is_active boolean default true,
    created_at timestamptz default now()
);

insert into public.subscription_plans
(name, academic_category, amount_ksh, validity_type, validity_months)
values
('Undergraduate', 'Undergraduate', 100, 'four_months', 4),
('Diploma', 'Diploma', 100, 'four_months', 4),
('Certificate', 'Certificate', 100, 'four_months', 4),
('Masters', 'Masters', 500, 'semester', null),
('PhD', 'PhD', 500, 'semester', null)
on conflict (name) do nothing;


-- =====================================================
-- 4. SUBSCRIPTIONS
-- =====================================================

create table public.subscriptions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    plan_id uuid references public.subscription_plans(id),
    institution_id uuid references public.institutions(id),
    amount_paid numeric(10,2) not null,
    start_date timestamptz,
    expiry_date timestamptz,
    status text not null default 'pending'
        check(status in ('pending','active','expired','cancelled','failed')),
    auto_renew_enabled boolean default false,
    next_billing_date timestamptz,
    created_at timestamptz default now()
);

create index subscriptions_user_idx
on public.subscriptions(user_id);

create index subscriptions_expiry_idx
on public.subscriptions(expiry_date);


-- =====================================================
-- 5. PAYMENTS
-- =====================================================

create table public.payments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    service_type text not null,
    reference_id uuid,
    amount numeric(10,2) not null,
    currency text default 'KES',
    payment_method text default 'M-Pesa',
    mpesa_receipt text unique,
    checkout_request_id text unique,
    merchant_request_id text,
    phone_number text,
    status text not null default 'pending'
        check(status in ('pending','successful','failed','cancelled')),
    payment_metadata jsonb default '{}',
    created_at timestamptz default now(),
    verified_at timestamptz
);

create index payments_user_idx
on public.payments(user_id);


-- =====================================================
-- 6. ACADEMIC LIBRARY
-- =====================================================

create table public.library_resources (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid references public.institutions(id),
    programme_id uuid references public.programmes(id),
    academic_unit_id uuid references public.academic_units(id),
    uploaded_by uuid references auth.users(id),
    title text not null,
    description text,
    category text not null,
    file_url text,
    external_url text,
    visibility text not null default 'institution'
        check(visibility in ('institution','national','public')),
    approval_status text not null default 'pending'
        check(approval_status in ('pending','approved','rejected')),
    is_ai_generated boolean default false,
    source_name text,
    licence_information text,
    rights_verified boolean default false,
    created_at timestamptz default now()
);

create index library_resources_institution_idx
on public.library_resources(institution_id);

create index library_resources_unit_idx
on public.library_resources(academic_unit_id);


-- =====================================================
-- 7. STUDENT CONTRIBUTIONS
-- =====================================================

create table public.contributions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    academic_unit_id uuid references public.academic_units(id),
    title text not null,
    file_url text,
    category text,
    rights_confirmed boolean default false,
    ai_screening_status text default 'pending',
    approval_status text default 'pending'
        check(approval_status in ('pending','approved','rejected')),
    reviewer_id uuid references auth.users(id),
    review_notes text,
    created_at timestamptz default now()
);


-- =====================================================
-- 8. AI REPORT GENERATOR
-- =====================================================

create table public.report_requests (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    title text not null,
    report_type text not null,
    reference_file_url text,
    supporting_files jsonb default '[]',
    instructions text,
    price_ksh numeric(10,2) not null,
    payment_id uuid references public.payments(id),
    status text default 'pending'
        check(status in ('pending','paid','processing','completed','failed')),
    generated_file_url text,
    created_at timestamptz default now()
);


-- =====================================================
-- 9. AI ASSIGNMENT ASSISTANT
-- =====================================================

create table public.assignment_requests (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    title text not null,
    subject text,
    question_count integer not null,
    uploaded_file_url text,
    instructions text,
    price_ksh numeric(10,2) not null,
    payment_id uuid references public.payments(id),
    status text default 'pending'
        check(status in ('pending','paid','processing','completed','failed')),
    generated_file_url text,
    created_at timestamptz default now()
);


-- =====================================================
-- 10. PROJECT EXPLORER
-- =====================================================

create table public.project_ideas (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    faculty_name text,
    programme_name text,
    description text,
    objectives jsonb default '[]',
    methodology text,
    estimated_budget numeric(10,2),
    estimated_duration text,
    difficulty text,
    references jsonb default '[]',
    is_published boolean default false,
    created_at timestamptz default now()
);

create table public.student_projects (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    project_idea_id uuid references public.project_ideas(id),
    title text not null,
    proposal text,
    methodology text,
    budget jsonb default '{}',
    timeline jsonb default '[]',
    workspace_data jsonb default '{}',
    payment_id uuid references public.payments(id),
    status text default 'in_progress',
    created_at timestamptz default now()
);


-- =====================================================
-- 11. SHORT COURSES ACADEMY
-- =====================================================

create table public.short_courses (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    description text,
    category text,
    delivery_mode text not null
        check(delivery_mode in ('ai_led','instructor_led','hybrid')),
    instructor_id uuid references auth.users(id),
    is_published boolean default false,
    created_at timestamptz default now()
);

create table public.course_lessons (
    id uuid primary key default gen_random_uuid(),
    course_id uuid references public.short_courses(id) on delete cascade,
    title text not null,
    content text,
    video_url text,
    lesson_order integer,
    created_at timestamptz default now()
);

create table public.course_enrolments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    course_id uuid references public.short_courses(id),
    progress_percentage numeric(5,2) default 0,
    status text default 'enrolled',
    enrolled_at timestamptz default now(),
    unique(user_id, course_id)
);

create table public.course_assignments (
    id uuid primary key default gen_random_uuid(),
    course_id uuid references public.short_courses(id) on delete cascade,
    title text not null,
    instructions text,
    rubric jsonb default '{}',
    maximum_marks numeric(6,2),
    created_at timestamptz default now()
);

create table public.course_submissions (
    id uuid primary key default gen_random_uuid(),
    assignment_id uuid references public.course_assignments(id),
    user_id uuid references auth.users(id),
    submission_url text,
    marks_awarded numeric(6,2),
    feedback text,
    marking_status text default 'pending',
    submitted_at timestamptz default now()
);

create table public.course_certificates (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    course_id uuid references public.short_courses(id),
    certificate_number text unique not null,
    completion_score numeric(5,2),
    verification_code uuid default gen_random_uuid(),
    pdf_url text,
    download_payment_id uuid references public.payments(id),
    issued_at timestamptz default now()
);


-- =====================================================
-- 12. COMMUNITY
-- =====================================================

create table public.community_posts (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    content text not null,
    attachment_url text,
    is_hidden boolean default false,
    created_at timestamptz default now()
);

create table public.community_comments (
    id uuid primary key default gen_random_uuid(),
    post_id uuid references public.community_posts(id) on delete cascade,
    user_id uuid references auth.users(id),
    parent_comment_id uuid references public.community_comments(id),
    content text not null,
    created_at timestamptz default now()
);

create table public.community_reactions (
    id uuid primary key default gen_random_uuid(),
    post_id uuid references public.community_posts(id) on delete cascade,
    user_id uuid references auth.users(id),
    reaction text not null,
    created_at timestamptz default now(),
    unique(post_id, user_id)
);

create table public.community_polls (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    question text not null,
    options jsonb not null,
    closes_at timestamptz,
    created_at timestamptz default now()
);

create table public.community_poll_votes (
    id uuid primary key default gen_random_uuid(),
    poll_id uuid references public.community_polls(id) on delete cascade,
    user_id uuid references auth.users(id),
    selected_option text not null,
    created_at timestamptz default now(),
    unique(poll_id, user_id)
);

create table public.direct_messages (
    id uuid primary key default gen_random_uuid(),
    sender_id uuid references auth.users(id),
    receiver_id uuid references auth.users(id),
    message text not null,
    attachment_url text,
    read_at timestamptz,
    created_at timestamptz default now()
);


-- =====================================================
-- 13. STUDENT MARKETPLACE
-- =====================================================

create table public.marketplace_listings (
    id uuid primary key default gen_random_uuid(),
    seller_id uuid references auth.users(id),
    title text not null,
    description text,
    category text,
    price_ksh numeric(10,2),
    delivery_period text,
    portfolio_url text,
    status text default 'pending'
        check(status in ('pending','approved','paused','rejected','removed')),
    created_at timestamptz default now()
);

create table public.marketplace_orders (
    id uuid primary key default gen_random_uuid(),
    buyer_id uuid references auth.users(id),
    seller_id uuid references auth.users(id),
    listing_id uuid references public.marketplace_listings(id),
    agreed_price numeric(10,2),
    order_status text default 'pending'
        check(order_status in (
            'pending',
            'accepted',
            'in_progress',
            'delivered',
            'completed',
            'disputed',
            'cancelled'
        )),
    delivery_evidence text,
    created_at timestamptz default now()
);

create table public.marketplace_reviews (
    id uuid primary key default gen_random_uuid(),
    order_id uuid references public.marketplace_orders(id),
    reviewer_id uuid references auth.users(id),
    seller_id uuid references auth.users(id),
    rating integer check(rating between 1 and 5),
    review text,
    created_at timestamptz default now(),
    unique(order_id, reviewer_id)
);


-- =====================================================
-- 14. STUDENT SKILLS PORTFOLIO
-- =====================================================

create table public.portfolio_projects (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    title text not null,
    description text,
    skills jsonb default '[]',
    evidence_url text,
    is_public boolean default false,
    created_at timestamptz default now()
);


-- =====================================================
-- 15. NOTIFICATIONS
-- =====================================================

create table public.notifications (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users(id),
    title text not null,
    message text not null,
    notification_type text,
    is_read boolean default false,
    created_at timestamptz default now()
);


-- =====================================================
-- 16. ADMIN AUDIT LOG
-- =====================================================

create table public.admin_audit_logs (
    id uuid primary key default gen_random_uuid(),
    admin_id uuid references auth.users(id),
    action text not null,
    table_name text,
    record_id uuid,
    details jsonb default '{}',
    created_at timestamptz default now()
);


-- =====================================================
-- 17. UPDATED_AT TRIGGER
-- =====================================================

create or replace function public.update_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

create trigger update_profile_timestamp
before update on public.profiles
for each row execute function public.update_updated_at();


-- =====================================================
-- 18. AUTOMATIC PROFILE CREATION
-- =====================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (
        id,
        full_name,
        email
    )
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
for each row execute procedure public.handle_new_user();


-- =====================================================
-- 19. SECURITY HELPER FUNCTIONS
-- =====================================================

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.user_roles
        where user_id = auth.uid()
        and role = 'admin'
    );
$$;

create or replace function public.is_content_manager()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.user_roles
        where user_id = auth.uid()
        and role in ('admin','content_manager')
    );
$$;


-- =====================================================
-- 20. ENABLE ROW LEVEL SECURITY
-- =====================================================

alter table public.institutions enable row level security;
alter table public.campuses enable row level security;
alter table public.faculties enable row level security;
alter table public.programmes enable row level security;
alter table public.academic_periods enable row level security;
alter table public.academic_units enable row level security;
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.payments enable row level security;
alter table public.library_resources enable row level security;
alter table public.contributions enable row level security;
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


-- =====================================================
-- 21. PUBLIC CATALOGUE POLICIES
-- =====================================================

create policy "Read active institutions"
on public.institutions for select
using (is_active = true or public.is_admin());

create policy "Admins manage institutions"
on public.institutions for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read campuses"
on public.campuses for select
using (true);

create policy "Admins manage campuses"
on public.campuses for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read faculties"
on public.faculties for select
using (true);

create policy "Admins manage faculties"
on public.faculties for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read programmes"
on public.programmes for select
using (true);

create policy "Admins manage programmes"
on public.programmes for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read academic periods"
on public.academic_periods for select
using (true);

create policy "Admins manage periods"
on public.academic_periods for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read academic units"
on public.academic_units for select
using (true);

create policy "Admins manage academic units"
on public.academic_units for all
using (public.is_admin())
with check (public.is_admin());


-- =====================================================
-- 22. PROFILE POLICIES
-- =====================================================

create policy "Users read own profile"
on public.profiles for select
using (id = auth.uid() or public.is_admin());

create policy "Users update own profile"
on public.profiles for update
using (id = auth.uid())
with check (id = auth.uid());

create policy "Admins manage profiles"
on public.profiles for all
using (public.is_admin())
with check (public.is_admin());

create policy "Users read own roles"
on public.user_roles for select
using (user_id = auth.uid() or public.is_admin());

create policy "Admins manage roles"
on public.user_roles for all
using (public.is_admin())
with check (public.is_admin());


-- =====================================================
-- 23. SUBSCRIPTION AND PAYMENT POLICIES
-- =====================================================

create policy "Read active plans"
on public.subscription_plans for select
using (is_active = true or public.is_admin());

create policy "Admins manage plans"
on public.subscription_plans for all
using (public.is_admin())
with check (public.is_admin());

create policy "Users read own subscriptions"
on public.subscriptions for select
using (user_id = auth.uid() or public.is_admin());

create policy "Users read own payments"
on public.payments for select
using (user_id = auth.uid() or public.is_admin());

-- Payment creation, confirmation and subscription activation
-- must be performed by trusted backend functions.
-- No public INSERT or UPDATE policy is intentionally provided.


-- =====================================================
-- 24. LIBRARY POLICIES
-- =====================================================

create policy "Read approved public resources"
on public.library_resources for select
using (
    approval_status = 'approved'
    and visibility = 'public'
);

create policy "Read approved national resources"
on public.library_resources for select
using (
    approval_status = 'approved'
    and visibility = 'national'
);

create policy "Read own institution resources"
on public.library_resources for select
using (
    approval_status = 'approved'
    and visibility = 'institution'
    and institution_id = (
        select institution_id
        from public.profiles
        where id = auth.uid()
    )
);

create policy "Content managers manage resources"
on public.library_resources for all
using (public.is_content_manager())
with check (public.is_content_manager());

create policy "Users submit contributions"
on public.contributions for insert
with check (
    user_id = auth.uid()
    and rights_confirmed = true
);

create policy "Users read own contributions"
on public.contributions for select
using (user_id = auth.uid() or public.is_content_manager());

create policy "Content managers review contributions"
on public.contributions for update
using (public.is_content_manager())
with check (public.is_content_manager());


-- =====================================================
-- 25. PRIVATE ACADEMIC SERVICE RECORDS
-- =====================================================

create policy "Users read own reports"
on public.report_requests for select
using (user_id = auth.uid() or public.is_admin());

create policy "Users create own report requests"
on public.report_requests for insert
with check (user_id = auth.uid());

create policy "Users read own assignments"
on public.assignment_requests for select
using (user_id = auth.uid() or public.is_admin());

create policy "Users create own assignments"
on public.assignment_requests for insert
with check (user_id = auth.uid());

create policy "Read published project ideas"
on public.project_ideas for select
using (is_published = true or public.is_admin());

create policy "Admins manage project ideas"
on public.project_ideas for all
using (public.is_admin())
with check (public.is_admin());

create policy "Users read own projects"
on public.student_projects for select
using (user_id = auth.uid() or public.is_admin());

create policy "Users create own projects"
on public.student_projects for insert
with check (user_id = auth.uid());


-- =====================================================
-- 26. SHORT COURSE POLICIES
-- =====================================================

create policy "Read published courses"
on public.short_courses for select
using (is_published = true or public.is_admin());

create policy "Admins manage courses"
on public.short_courses for all
using (public.is_admin())
with check (public.is_admin());

create policy "Read lessons for published courses"
on public.course_lessons for select
using (
    exists (
        select 1
        from public.short_courses
        where id = course_id
        and is_published = true
    )
);

create policy "Admins manage lessons"
on public.course_lessons for all
using (public.is_admin())
with check (public.is_admin());

create policy "Users manage own enrolments"
on public.course_enrolments for all
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "Read course assignments"
on public.course_assignments for select
using (
    exists (
        select 1 from public.short_courses
        where id = course_id and is_published = true
    )
);

create policy "Users manage own submissions"
on public.course_submissions for all
using (user_id = auth.uid())
with check (user_id = auth.uid());

create policy "Users read own certificates"
on public.course_certificates for select
using (user_id = auth.uid());

create policy "Public certificate verification"
on public.course_certificates for select
using (true);


-- =====================================================
-- 27. COMMUNITY POLICIES
-- =====================================================

create policy "Members read visible posts"
on public.community_posts for select
using (auth.uid() is not null and (is_hidden = false or public.is_admin()));

create policy "Members create posts"
on public.community_posts for insert
with check (user_id = auth.uid());

create policy "Users manage own posts"
on public.community_posts for update
using (user_id = auth.uid() or public.is_admin())
with check (user_id = auth.uid() or public.is_admin());

create policy "Members read comments"
on public.community_comments for select
using (auth.uid() is not null);

create policy "Members create comments"
on public.community_comments for insert
with check (user_id = auth.uid());

create policy "Users read reactions"
on public.community_reactions for select
using (auth.uid() is not null);

create policy "Users create reactions"
on public.community_reactions for insert
with check (user_id = auth.uid());

create policy "Members read polls"
on public.community_polls for select
using (auth.uid() is not null);

create policy "Members create polls"
on public.community_polls for insert
with check (user_id = auth.uid());

create policy "Members read poll votes"
on public.community_poll_votes for select
using (auth.uid() is not null);

create policy "Members vote"
on public.community_poll_votes for insert
with check (user_id = auth.uid());

create policy "Users read their messages"
on public.direct_messages for select
using (
    sender_id = auth.uid()
    or receiver_id = auth.uid()
);

create policy "Users send messages"
on public.direct_messages for insert
with check (sender_id = auth.uid());


-- =====================================================
-- 28. MARKETPLACE POLICIES
-- =====================================================

create policy "Read approved marketplace listings"
on public.marketplace_listings for select
using (
    status = 'approved'
    or seller_id = auth.uid()
    or public.is_admin()
);

create policy "Sellers create listings"
on public.marketplace_listings for insert
with check (seller_id = auth.uid());

create policy "Sellers manage own listings"
on public.marketplace_listings for update
using (seller_id = auth.uid() or public.is_admin())
with check (seller_id = auth.uid() or public.is_admin());

create policy "Order participants read orders"
on public.marketplace_orders for select
using (
    buyer_id = auth.uid()
    or seller_id = auth.uid()
    or public.is_admin()
);

create policy "Buyers create orders"
on public.marketplace_orders for insert
with check (buyer_id = auth.uid());

create policy "Order participants read reviews"
on public.marketplace_reviews for select
using (auth.uid() is not null);

create policy "Buyers create reviews"
on public.marketplace_reviews for insert
with check (reviewer_id = auth.uid());


-- =====================================================
-- 29. PORTFOLIO POLICIES
-- =====================================================

create policy "Read public portfolios"
on public.portfolio_projects for select
using (is_public = true or user_id = auth.uid());

create policy "Users manage own portfolio"
on public.portfolio_projects for all
using (user_id = auth.uid() or public.is_admin())
with check (user_id = auth.uid() or public.is_admin());


-- =====================================================
-- 30. NOTIFICATION POLICIES
-- =====================================================

create policy "Users read own notifications"
on public.notifications for select
using (user_id = auth.uid() or public.is_admin());

create policy "Users update own notifications"
on public.notifications for update
using (user_id = auth.uid())
with check (user_id = auth.uid());


-- =====================================================
-- 31. ADMIN AUDIT POLICIES
-- =====================================================

create policy "Admins read audit logs"
on public.admin_audit_logs for select
using (public.is_admin());

create policy "Admins create audit logs"
on public.admin_audit_logs for insert
with check (public.is_admin());


-- =====================================================
-- END OF EDUHUB KENYA DATABASE SCHEMA
-- =====================================================
