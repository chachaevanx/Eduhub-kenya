# EduHub Kenya

**One Platform. Every Institution. Unlimited Learning Opportunities.**

EduHub Kenya is a nationwide, multi-institution digital learning platform designed to connect university, college, TVET and other recognised institution students through academic resources, AI-powered learning tools, short courses, collaboration and professional skills development.

## 1. Main Features

### Academic Library
- Institution-specific academic resources.
- National shared learning library.
- Notes, past papers, revision materials and practical guides.
- Programme, academic level, semester and unit organisation.
- Content review and copyright compliance.

### AI Academic Tools
- AI Assignment Assistant.
- AI Report Generator.
- AI Project Explorer and Workspace.
- AI Learning Assistant.
- Quizzes, revision exercises and explanations.

### Free Short Courses Academy
- Computer applications.
- Programming and web development.
- Digital marketing and graphic design.
- Data analytics and AI tools.
- Entrepreneurship and business skills.
- Practical assignments, assessments and certificates.

### Student Community
- One shared national community.
- Discussions, comments and private messaging.
- Polls and surveys.
- Academic collaboration and knowledge sharing.
- Moderation and reporting.

### Student Marketplace
- Student service listings.
- Seller profiles and portfolios.
- Buyer enquiries and orders.
- Reviews and ratings.
- Marketplace administration.

### Student Dashboard
- Academic progress.
- Subscription information.
- Course performance.
- Assignment and quiz results.
- Contributions and certificates.
- Skills portfolio.

## 2. Technology

Proposed architecture:

- HTML, CSS and JavaScript.
- Supabase Authentication.
- Supabase PostgreSQL database.
- Supabase Storage.
- Supabase Realtime.
- Cloudflare Pages and Workers.
- Safaricom M-Pesa Daraja API.
- Server-side AI integrations.

## 3. Project Structure

```text
EduHub-Kenya/
├── index.html
├── assets/
│   ├── css/
│   │   └── styles.css
│   └── js/
│       └── app.js
├── supabase/
│   └── schema.sql
├── docs/
│   ├── BUILD_PLAN.md
│   └── FEATURES.md
├── .env.example
└── README.md
```

## 4. Subscription Pricing

| Student Category | Fee | Validity |
|---|---:|---|
| Undergraduate | KSh 100 | Four months |
| Diploma | KSh 100 | Four months |
| Certificate | KSh 100 | Four months |
| Master's | KSh 500 | One semester |
| PhD | KSh 500 | One semester |

Separate AI services and certificate downloads have their own charges.

## 5. Security

- Use Supabase Row Level Security.
- Keep privileged keys and payment credentials server-side.
- Verify M-Pesa transactions through a secure backend.
- Restrict institutional resources according to access permissions.
- Protect student records and private messages.
- Review uploaded resources before publication.

## 6. Development Status

The current frontend is a starting prototype. Database setup, authentication, storage, payment processing, AI integrations, subscription enforcement, course assessments and marketplace transactions still require backend implementation and testing.

Do not treat demo interactions as completed production services.

## 7. Deployment

The frontend can be deployed using GitHub Pages or Cloudflare Pages.

Supabase and backend services must be configured separately before real user registration, payments or protected academic services can work.

## 8. Project Goal

To build a reliable, accessible and affordable national digital academic ecosystem that supports students across Kenya's recognised learning institutions.
