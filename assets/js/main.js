"use strict";

/* =========================================
   EDUHUB KENYA - MAIN JAVASCRIPT
   VERSION 2.1
========================================= */

/* =========================================
   1. GENERAL UTILITIES
========================================= */

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => document.querySelectorAll(selector);

function showToast(message, type = "success") {
    let toast = $("#toastNotification");

    if (!toast) {
        toast = document.createElement("div");
        toast.id = "toastNotification";

        Object.assign(toast.style, {
            position: "fixed",
            bottom: "22px",
            right: "20px",
            left: "20px",
            maxWidth: "420px",
            margin: "auto",
            padding: "15px 20px",
            borderRadius: "10px",
            color: "#ffffff",
            background: "#16845b",
            boxShadow: "0 5px 20px rgba(0,0,0,.2)",
            zIndex: "99999",
            fontSize: "14px",
            textAlign: "center"
        });

        document.body.appendChild(toast);
    }

    toast.style.background =
        type === "error" ? "#c0392b" :
        type === "warning" ? "#e59b25" :
        "#16845b";

    toast.textContent = message;
    toast.style.display = "block";

    clearTimeout(window.eduHubToastTimer);

    window.eduHubToastTimer = setTimeout(() => {
        toast.style.display = "none";
    }, 3500);
}

/* =========================================
   2. CURRENT YEAR
========================================= */

const yearElement = $("#currentYear") || $("#year");

if (yearElement) {
    yearElement.textContent = new Date().getFullYear();
}

/* =========================================
   3. MOBILE NAVIGATION
========================================= */

const menuToggle = $("#menuToggle");
const mainNavigation = $("#mainNavigation");

if (menuToggle && mainNavigation) {
    menuToggle.addEventListener("click", () => {
        mainNavigation.classList.toggle("active");

        menuToggle.setAttribute(
            "aria-expanded",
            mainNavigation.classList.contains("active")
        );
    });

    mainNavigation.querySelectorAll("a").forEach(link => {
        link.addEventListener("click", () => {
            mainNavigation.classList.remove("active");
            menuToggle.setAttribute("aria-expanded", "false");
        });
    });
}

/* =========================================
   4. MAIN PAGE NAVIGATION
========================================= */

function showPage(pageId) {
    const sections = $$(".page-section");

    if (!sections.length) return;

    let target = document.getElementById(pageId);

    if (!target) {
        target = document.getElementById("home");
        pageId = "home";
    }

    sections.forEach(section => {
        section.classList.remove("active");
        section.style.display = "";
    });

    target.classList.add("active");

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });

    $$(".nav-link").forEach(link => {
        link.classList.toggle(
            "active",
            link.dataset.page === pageId
        );
    });
}

$$("[data-page]").forEach(link => {
    link.addEventListener("click", function (event) {
        const pageId = this.dataset.page;

        if (!pageId) return;

        event.preventDefault();
        showPage(pageId);
    });
});

/* =========================================
   5. HOMEPAGE SECTION NAVIGATION
========================================= */

function navigateToSection(sectionId) {
    const section = document.getElementById(sectionId);

    if (!section) {
        showToast("Section is not available yet.", "warning");
        return;
    }

    const parentPage = section.closest(".page-section");

    if (parentPage) {
        showPage(parentPage.id);
    }

    setTimeout(() => {
        section.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    }, 100);
}

$$("[data-section]").forEach(button => {
    button.addEventListener("click", function (event) {
        event.preventDefault();
        navigateToSection(this.dataset.section);
    });
});

/* =========================================
   6. LOGIN AND REGISTRATION NAVIGATION
========================================= */

function openLogin() {
    showPage("login");
}

function openRegistration() {
    showPage("register");
}

[
    "#loginButton",
    "#footerLogin"
].forEach(selector => {
    const button = $(selector);

    if (button) {
        button.addEventListener("click", openLogin);
    }
});

[
    "#registerButton",
    "#heroRegister",
    "#finalRegister",
    "#footerRegister"
].forEach(selector => {
    const button = $(selector);

    if (button) {
        button.addEventListener("click", openRegistration);
    }
});

const switchToRegister = $("#switchToRegister");

if (switchToRegister) {
    switchToRegister.addEventListener("click", event => {
        event.preventDefault();
        openRegistration();
    });
}

const switchToLogin = $("#switchToLogin");

if (switchToLogin) {
    switchToLogin.addEventListener("click", event => {
        event.preventDefault();
        openLogin();
    });
}

/* =========================================
   7. EXPLORE BUTTONS
========================================= */

[
    "#exploreFeatures",
    "#exploreLibrary"
].forEach(selector => {
    const button = $(selector);

    if (button) {
        button.addEventListener("click", () => {
            navigateToSection("features");
        });
    }
});

/* =========================================
   8. DASHBOARD NAVIGATION
========================================= */

$$("[data-dashboard]").forEach(button => {
    button.addEventListener("click", function (event) {
        event.preventDefault();

        const sectionId = this.dataset.dashboard;

        showPage("dashboard");

        setTimeout(() => {
            const dashboardSection =
                document.getElementById(sectionId);

            if (dashboardSection) {
                dashboardSection.scrollIntoView({
                    behavior: "smooth",
                    block: "start"
                });
            }
        }, 100);
    });
});

/* =========================================
   9. DASHBOARD WELCOME
========================================= */

function updateDashboardWelcome() {
    const welcome = $("#dashboardWelcome");

    if (!welcome) return;

    try {
        const user = JSON.parse(
            localStorage.getItem("eduhub_demo_user") || "null"
        );

        if (user && user.name) {
            welcome.textContent = "Welcome, " + user.name;
        } else {
            welcome.textContent = "Welcome to EduHub Kenya";
        }
    } catch (error) {
        welcome.textContent = "Welcome to EduHub Kenya";
    }
}

/* =========================================
   10. REGISTRATION FORM
========================================= */

const registrationForm = $("#registrationForm");

if (registrationForm) {
    registrationForm.addEventListener("submit", function (event) {
        event.preventDefault();

        const password = $("#registerPassword");
        const confirmPassword = $("#confirmPassword");
        const terms = $("#acceptTerms");

        if (!registrationForm.reportValidity()) return;

        if (
            password &&
            confirmPassword &&
            password.value !== confirmPassword.value
        ) {
            showToast("Passwords do not match.", "error");
            return;
        }

        if (terms && !terms.checked) {
            showToast("Please accept the terms and conditions.", "error");
            return;
        }

        showToast(
            "Registration is awaiting secure backend integration.",
            "warning"
        );
    });
}

/* =========================================
   11. LOGIN FORM
========================================= */

const loginForm = $("#loginForm");

if (loginForm) {
    loginForm.addEventListener("submit", function (event) {
        event.preventDefault();

        showToast(
            "Login will be activated after secure backend integration.",
            "warning"
        );
    });
}

/* =========================================
   12. FORGOT PASSWORD
========================================= */

const forgotPassword = $("#forgotPassword");

if (forgotPassword) {
    forgotPassword.addEventListener("click", event => {
        event.preventDefault();

        showToast(
            "Password recovery will be activated with backend authentication.",
            "warning"
        );
    });
}

/* =========================================
   13. LOGOUT
========================================= */

const logoutButton = $("#logoutButton");

if (logoutButton) {
    logoutButton.addEventListener("click", () => {
        localStorage.removeItem("eduhub_demo_user");

        showToast("Demo session ended.", "success");
        showPage("home");
        updateDashboardWelcome();
    });
}

/* =========================================
   14. SUBSCRIPTION PLANS
========================================= */

const subscriptionPlans = [
    {
        selector: "#certificatePlan",
        name: "Certificate",
        price: 100
    },
    {
        selector: "#diplomaPlan",
        name: "Diploma",
        price: 100
    },
    {
        selector: "#undergraduatePlan",
        name: "Undergraduate",
        price: 100
    },
    {
        selector: "#mastersPlan",
        name: "Masters",
        price: 500
    },
    {
        selector: "#phdPlan",
        name: "PhD",
        price: 500
    }
];

subscriptionPlans.forEach(plan => {
    const button = $(plan.selector);

    if (!button) return;

    button.addEventListener("click", () => {
        const period = ["Masters", "PhD"].includes(plan.name)
            ? "per semester"
            : "per 4 months";

        showToast(
            plan.name + " subscription: KSh " +
            plan.price + " " + period +
            ". Payment integration is pending.",
            "warning"
        );
    });
});

/* =========================================
   15. AI SERVICES NAVIGATION
========================================= */

/*
   IMPORTANT:
   Both report generator cards use:
   data-service="reports"

   Assignment Solver uses:
   data-service="assignments"
*/

$$("[data-service]").forEach(button => {
    button.addEventListener("click", function (event) {
        event.preventDefault();

        const service = this.getAttribute("data-service");

        if (service === "reports") {
            window.location.href = "./report-generator.html";
            return;
        }

        if (service === "assignments") {
            window.location.href = "./assignment-solver.html";
            return;
        }

        const serviceMessages = {
            projects: "AI Project Explorer is being prepared.",
            learning: "AI Learning Assistant is being prepared."
        };

        showToast(
            serviceMessages[service] ||
            "This service is being prepared.",
            "warning"
        );
    });
});

/* =========================================
   16. AI GUIDE PANEL
========================================= */

const aiGuideToggle = $("#aiGuideToggle");
const aiGuidePanel = $("#aiGuidePanel");
const closeAiGuide = $("#closeAiGuide");

if (aiGuideToggle && aiGuidePanel) {
    aiGuideToggle.addEventListener("click", () => {
        aiGuidePanel.classList.toggle("active");
    });
}

if (closeAiGuide && aiGuidePanel) {
    closeAiGuide.addEventListener("click", () => {
        aiGuidePanel.classList.remove("active");
    });
}

/* =========================================
   17. AI GUIDE MESSAGES
========================================= */

const aiGuideForm = $("#aiGuideForm");
const aiGuideInput = $("#aiGuideInput");
const aiGuideMessages = $("#aiGuideMessages");

function addGuideMessage(message, sender = "bot") {
    if (!aiGuideMessages) return;

    const messageElement = document.createElement("div");

    messageElement.className =
        sender === "user" ? "user-message" : "bot-message";

    messageElement.textContent = message;

    aiGuideMessages.appendChild(messageElement);

    aiGuideMessages.scrollTop =
        aiGuideMessages.scrollHeight;
}

function getGuideResponse(question) {
    const text = question.toLowerCase();

    if (text.includes("report")) {
        return "You can use the AI Report Generator on EduHub Kenya to prepare academic reports.";
    }

    if (
        text.includes("assignment") ||
        text.includes("solve")
    ) {
        return "Use the AI Assignment Solver to submit assignment questions for step-by-step solutions.";
    }

    if (
        text.includes("course") ||
        text.includes("learn")
    ) {
        return "EduHub Kenya provides a Short Courses Academy for developing practical skills.";
    }

    if (text.includes("library")) {
        return "The Academic Library is designed to help students find learning resources and academic materials.";
    }

    if (
        text.includes("payment") ||
        text.includes("price")
    ) {
        return "The AI tools will show the applicable price before M-Pesa payment is requested.";
    }

    return "Welcome to EduHub Kenya. I can guide you around the academic tools, learning resources and student services. Live AI assistance will be connected through the backend.";
}

if (aiGuideForm && aiGuideInput) {
    aiGuideForm.addEventListener("submit", function (event) {
        event.preventDefault();

        const question = aiGuideInput.value.trim();

        if (!question) return;

        addGuideMessage(question, "user");

        aiGuideInput.value = "";

        setTimeout(() => {
            addGuideMessage(getGuideResponse(question));
        }, 400);
    });
}

/* =========================================
   18. NOTIFICATIONS
========================================= */

const notificationButton = $("#notificationButton");

if (notificationButton) {
    notificationButton.addEventListener("click", () => {
        showToast(
            "You currently have no new notifications.",
            "warning"
        );
    });
}

/* =========================================
   19. INSTITUTION CATALOGUE
========================================= */

$$("[data-institution]").forEach(button => {
    button.addEventListener("click", () => {
        showToast(
            "Institution catalogue will be connected to the database.",
            "warning"
        );
    });
});

/* =========================================
   20. SAFE HOMEPAGE INITIALIZATION
========================================= */

document.addEventListener("DOMContentLoaded", function () {

    /*
       Always start on the EduHub homepage.
       Do not automatically open an AI tool.
    */

    if (
        document.querySelector(".page-section") &&
        document.getElementById("home")
    ) {
        showPage("home");
    }

    updateDashboardWelcome();

});

/* =========================================
   END OF EDUHUB KENYA MAIN JAVASCRIPT
========================================= */
               
