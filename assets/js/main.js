/* =========================================
   EDUHUB AI SERVICES NAVIGATION
========================================= */

document.querySelectorAll("[data-service]").forEach(button => {
    button.addEventListener("click", function () {
        const service = this.dataset.service;

        if (service === "reports") {
            window.location.href = "report-generator.html";
            return;
        }

        if (service === "assignments") {
            window.location.href = "assignment-solver.html";
            return;
        }

        showToast(
            "This service is being prepared. Please check again soon.",
            "success"
        );
    });
});
