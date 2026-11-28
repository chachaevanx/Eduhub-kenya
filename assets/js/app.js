/* =====================================================
   EDUHUB KENYA
   Main Application JavaScript
===================================================== */

"use strict";

/* =====================================================
   1. GENERAL UTILITIES
===================================================== */

const $ = (selector) => document.querySelector(selector);

const $$ = (selector) => document.querySelectorAll(selector);

function showToast(message, type = "success") {
    const container = $("#toastContainer");

    if (!container) return;

    const toast = document.createElement("div");

    toast.className = `toast ${type}`;
    toast.textContent = message;

    container.appendChild(toast);

    setTimeout(() => {
        toast.remove();
    }, 4000);
}


/* =====================================================
   2. CURRENT YEAR
===================================================== */

const currentYear = $("#currentYear");

if (currentYear) {
    currentYear.textContent = new Date().getFullYear();
}


/* =====================================================
   3. MOBILE NAVIGATION
===================================================== */

const menuToggle = $("#menuToggle");
const mainNav = $("#mainNav");

if (menuToggle && mainNav) {

    menuToggle.addEventListener("click", () => {

        mainNav.classList.toggle("active");

        menuToggle.textContent =
            mainNav.classList.contains("active") ? "✕" : "☰";

    });

}


/* =====================================================
   4. MAIN PAGE NAVIGATION
===================================================== */

const pages = $$(".page-section");

function showPage(pageId) {

    const target = document.getElementById(pageId);

    if (!target) {
        showToast("This section is not available.", "error");
        return;
    }

    pages.forEach(page => {
        page.classList.remove("active");
    });

    target.classList.add("active");

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });

    if (mainNav) {
        mainNav.classList.remove("active");
    }

    if (menuToggle) {
        menuToggle.textContent = "☰";
    }

    if (pageId === "dashboard") {
        updateDashboardWelcome();
    }

}


/* =====================================================
   5. HOME AND SECTION NAVIGATION
===================================================== */

function navigateToSection(sectionId) {

    const home = $("#home");

    const target = document.getElementById(sectionId);

    if (!home || !target) return;

    showPage("home");

    setTimeout(() => {

        target.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });

    }, 100);

}


$$("[data-page]").forEach(button => {

    button.addEventListener("click", event => {

        event.preventDefault();

        const destination = button.dataset.page;

        if (destination === "home") {
            showPage("home");
        }

        else if (
            destination === "features" ||
            destination === "library" ||
            destination === "courses" ||
            destination === "community" ||
            destination === "marketplace"
        ) {

            navigateToSection(destination);

        }

        else {
            showPage(destination);
        }

    });

});


/* =====================================================
   6. LOGIN AND REGISTRATION NAVIGATION
===================================================== */

const loginButtons = [
    "#loginButton",
    "#footerLogin"
];

const registerButtons = [
    "#registerButton",
    "#heroRegister",
    "#finalRegister",
    "#footerRegister"
];

loginButtons.forEach(selector => {

    const button = $(selector);

    if (button) {
        button.addEventListener("click", () => {
            showPage("loginPage");
        });
    }

});


registerButtons.forEach(selector => {

    const button = $(selector);

    if (button) {
        button.addEventListener("click", () => {
            showPage("registerPage");
        });
    }

});


$("#switchToRegister")?.addEventListener("click", () => {
    showPage("registerPage");
});


$("#switchToLogin")?.addEventListener("click", () => {
    showPage("loginPage");
});


/* =====================================================
   7. EXPLORE BUTTONS
===================================================== */

$("#exploreButton")?.addEventListener("click", () => {
    navigateToSection("features");
});


$("#libraryButton")?.addEventListener("click", () => {
    navigateToSection("library");
});


$("#coursesButton")?.addEventListener("click", () => {
    navigateToSection("courses");
});


/* =====================================================
   8. DASHBOARD NAVIGATION
===================================================== */

function openDashboardSection(sectionName) {

    const dashboardSections = $$(".dashboard-content");

    dashboardSections.forEach(section => {
        section.classList.remove("active");
    });

    const selectedSection = $(
        `#dashboard-${sectionName}`
    );

    if (selectedSection) {

        selectedSection.classList.add("active");

    } else {

        showToast("Dashboard section not found.", "error");

        return;

    }

    $$(".dashboard-link[data-dashboard]").forEach(button => {

        button.classList.remove("active");

        if (button.dataset.dashboard === sectionName) {
            button.classList.add("active");
        }

    });

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });

}


$$("[data-dashboard]").forEach(button => {

    button.addEventListener("click", () => {

        openDashboardSection(
            button.dataset.dashboard
        );

    });

});


$("#dashboardButton")?.addEventListener("click", () => {

    showPage("dashboard");

    openDashboardSection("overview");

});


/* =====================================================
   9. DASHBOARD WELCOME INFORMATION
===================================================== */

function updateDashboardWelcome() {

    const savedUser = localStorage.getItem("eduhub_demo_user");

    if (!savedUser) return;

    try {

        const user = JSON.parse(savedUser);

        $("#dashboardUserName").textContent =
            user.name || "Student";

        $("#dashboardInstitution").textContent =
            user.institution || "My Institution";

        $("#dashboardGreeting").textContent =
            `Welcome, ${user.name || "Student"}!`;

        $("#profileInstitution").textContent =
            user.institution || "Not set";

        $("#profileProgramme").textContent =
            user.programme || "Not set";

        $("#profileLevel").textContent =
            user.level || "Not set";

        $("#profilePeriod").textContent =
            user.period || "Not set";

    } catch (error) {

        console.error("Unable to load dashboard information.");

    }

}


/* =====================================================
   10. REGISTRATION FORM VALIDATION
===================================================== */

const registerForm = $("#registerForm");

if (registerForm) {

    registerForm.addEventListener("submit", event => {

        event.preventDefault();

        const name = $("#fullName").value.trim();

        const email = $("#registerEmail").value.trim();

        const institution = $("#institution").value;

        const programme = $("#programme").value.trim();

        const level = $("#academicLevel").value;

        const year = $("#academicYear").value.trim();

        const period = $("#academicPeriod").value.trim();

        const password = $("#registerPassword").value;

        const confirmPassword = $("#confirmPassword").value;

        const terms = $("#termsAgreement").checked;


        if (
            !name ||
            !email ||
            !institution ||
            !programme ||
            !level ||
            !year ||
            !period ||
            !password
        ) {

            showToast("Please complete all required fields.", "error");

            return;

        }


        if (password.length < 8) {

            showToast(
                "Your password must contain at least 8 characters.",
                "error"
            );

            return;

        }


        if (password !== confirmPassword) {

            showToast(
                "Your passwords do not match.",
                "error"
            );

            return;

        }


        if (!terms) {

            showToast(
                "Please accept the terms and conditions.",
                "error"
            );

            return;

        }


        /*
          Registration is not activated here.

          Real registration will be connected to
          Supabase Authentication in the backend stage.

          Never store user passwords in localStorage.
        */

        showToast(
            "Your information is valid. Account registration will be activated after Supabase integration.",
            "success"
        );

    });

}


/* =====================================================
   11. LOGIN FORM
===================================================== */

const loginForm = $("#loginForm");

if (loginForm) {

    loginForm.addEventListener("submit", event => {

        event.preventDefault();

        const email = $("#loginEmail").value.trim();

        const password = $("#loginPassword").value;

        if (!email || !password) {

            showToast(
                "Enter your email and password.",
                "error"
            );

            return;

        }

        /*
          Actual authentication will use Supabase Auth.

          No password is saved or checked locally.
        */

        showToast(
            "Login will be activated after Supabase authentication is connected.",
            "error"
        );

    });

}


/* =====================================================
   12. FORGOT PASSWORD
===================================================== */

$("#forgotPassword")?.addEventListener("click", () => {

    const email = $("#loginEmail").value.trim();

    if (!email) {

        showToast(
            "Enter your email address first.",
            "error"
        );

        return;

    }

    showToast(
        "Password recovery will be connected through Supabase email authentication.",
        "success"
    );

});


/* =====================================================
   13. LOGOUT
===================================================== */

$("#logoutButton")?.addEventListener("click", () => {

    /*
      Actual logout will be handled by Supabase Auth.

      This removes only temporary demonstration data.
    */

    localStorage.removeItem("eduhub_demo_user");

    showToast(
        "Demo session information cleared.",
        "success"
    );

    showPage("home");

});


/* =====================================================
   14. SUBSCRIPTION PLAN BUTTONS
===================================================== */

const subscriptionPlans = {

    certificatePlan: {
        name: "Certificate",
        amount: 100,
        validity: "Four months"
    },

    diplomaPlan: {
        name: "Diploma",
        amount: 100,
        validity: "Four months"
    },

    undergraduatePlan: {
        name: "Undergraduate",
        amount: 100,
        validity: "Four months"
    },

    mastersPlan: {
        name: "Master's",
        amount: 500,
        validity: "One semester"
    },

    phdPlan: {
        name: "PhD",
        amount: 500,
        validity: "One semester"
    }

};


Object.entries(subscriptionPlans).forEach(([id, plan]) => {

    const button = document.getElementById(id);

    if (!button) return;

    button.addEventListener("click", () => {

        showToast(
            `${plan.name}: KSh ${plan.amount} for ${plan.validity}. M-Pesa payment will be connected later.`,
            "success"
        );

    });

});


$("#renewSubscription")?.addEventListener("click", () => {

    showToast(
        "Subscription renewal and M-Pesa payments will be connected in the payment integration stage."
    );

});


/* =====================================================
   15. FEATURE BUTTONS
===================================================== */

$$("[data-service]").forEach(button => {

    button.addEventListener("click", () => {

        const service = button.dataset.service;

        const messages = {

            reports:
                "The AI Report Generator will support laboratory, engineering, fieldwork, industrial attachment and research reports.",

            assignments:
                "The AI Assignment Assistant will provide worked solutions and explanations.",

            projects:
                "The AI Project Explorer will help you discover and develop academic projects.",

            learning:
                "The AI Learning Assistant will support revision, explanations, quizzes and academic learning."

        };

        showToast(
            messages[service] || "This service will be activated during backend integration."
        );

    });

});


/* =====================================================
   16. AI GUIDE PANEL
===================================================== */

const aiGuideButton = $("#aiGuideButton");

const aiGuidePanel = $("#aiGuidePanel");

const closeAiGuide = $("#closeAiGuide");


aiGuideButton?.addEventListener("click", () => {

    aiGuidePanel.classList.toggle("active");

});


closeAiGuide?.addEventListener("click", () => {

    aiGuidePanel.classList.remove("active");

});


/* =====================================================
   17. BASIC AI GUIDE RESPONSES
===================================================== */

function getGuideResponse(message) {

    const text = message.toLowerCase();

    if (
        text.includes("hello") ||
        text.includes("hi") ||
        text.includes("habari")
    ) {

        return "Hello! Welcome to EduHub Kenya. I can guide you through our academic library, AI services, short courses, community and marketplace.";

    }


    if (
        text.includes("register") ||
        text.includes("account") ||
        text.includes("sign up")
    ) {

        return "To join EduHub, select Join EduHub on the homepage and complete the registration form. Actual account creation will be enabled after backend integration.";

    }


    if (
        text.includes("login") ||
        text.includes("password")
    ) {

        return "Use the Login button to access your account. Password recovery will be available after Supabase authentication is configured.";

    }


    if (
        text.includes("library") ||
        text.includes("notes") ||
        text.includes("past papers")
    ) {

        return "EduHub has an academic library for approved notes, past papers, revision resources, videos and practical guides. Subscription access rules will be enforced by the backend.";

    }


    if (
        text.includes("course") ||
        text.includes("certificate")
    ) {

        return "EduHub offers free short courses in computer applications, programming, data analytics, graphic design, digital marketing and other practical skills.";

    }


    if (
        text.includes("report") ||
        text.includes("laboratory")
    ) {

        return "The AI Report Generator will support academic, laboratory, engineering, fieldwork, industrial attachment and research reports. Prices depend on report type.";

    }


    if (
        text.includes("assignment")
    ) {

        return "The AI Assignment Assistant will analyse uploaded questions and provide worked answers, explanations and calculations.";

    }


    if (
        text.includes("project")
    ) {

        return "The AI Project Explorer will help you discover project ideas and develop proposals, methodologies, budgets and project workspaces.";

    }


    if (
        text.includes("community") ||
        text.includes("chat")
    ) {

        return "EduHub has one shared community where registered members can post, comment, participate in polls, exchange ideas and communicate.";

    }


    if (
        text.includes("marketplace") ||
        text.includes("sell") ||
        text.includes("service")
    ) {

        return "The Student Skills Marketplace allows learners to advertise services, display portfolios, receive enquiries and connect with potential clients.";

    }


    if (
        text.includes("payment") ||
        text.includes("mpesa") ||
        text.includes("subscription")
    ) {

        return "EduHub subscriptions will use M-Pesa. Undergraduate, diploma and certificate subscriptions cost KSh 100 every four months. Master's and PhD subscriptions cost KSh 500 per semester.";

    }


    if (
        text.includes("swahili") ||
        text.includes("kiswahili")
    ) {

        return "Karibu EduHub Kenya! Jukwaa hili linasaidia wanafunzi kupata nyenzo za masomo, kujifunza ujuzi mpya na kushirikiana na wanafunzi wengine.";

    }


    return "Thank you for your question. I can help explain EduHub's academic library, AI tools, short courses, subscriptions, student community and marketplace. More advanced AI assistance will be connected through the backend.";

}


/* =====================================================
   18. AI GUIDE CHAT
===================================================== */

const aiGuideForm = $("#aiGuideForm");

const aiGuideInput = $("#aiGuideInput");

const aiGuideMessages = $("#aiGuideMessages");


function addGuideMessage(message, sender) {

    const bubble = document.createElement("div");

    bubble.className =
        sender === "user" ? "user-message" : "ai-message";

    bubble.textContent = message;

    aiGuideMessages.appendChild(bubble);

    aiGuideMessages.scrollTop =
        aiGuideMessages.scrollHeight;

}


if (aiGuideForm) {

    aiGuideForm.addEventListener("submit", event => {

        event.preventDefault();

        const message = aiGuideInput.value.trim();

        if (!message) return;

        addGuideMessage(message, "user");

        aiGuideInput.value = "";


        setTimeout(() => {

            const response = getGuideResponse(message);

            addGuideMessage(response, "ai");

        }, 400);

    });

}


/* =====================================================
   19. NOTIFICATIONS
===================================================== */

$("#notificationButton")?.addEventListener("click", () => {

    showToast(
        "Your notifications will appear here when the notification system is connected."
    );

});


/* =====================================================
   20. INSTITUTION REGISTRATION OPTIONS
===================================================== */

/*
  Institutions will be loaded from the official
  Admin-managed institution catalogue in Supabase.

  We deliberately do not insert invented institutions.
*/

const institutionSelect = $("#institution");

if (institutionSelect) {

    institutionSelect.innerHTML = `
        <option value="">
            Institution catalogue will load after backend connection
        </option>
    `;

    institutionSelect.disabled = true;

}


/* =====================================================
   21. INITIAL APPLICATION SETUP
===================================================== */

document.addEventListener("DOMContentLoaded", () => {

    showPage("home");

    updateDashboardWelcome();

    console.log("EduHub Kenya frontend initialized.");

    console.log(
        "Backend services are awaiting secure Supabase integration."
    );

});


/* =====================================================
   END OF EDUHUB KENYA APP.JS
===================================================== */
