export const PREMIUM_BOOK_UNAVAILABLE_MESSAGE = "It's currently unavailable. We will make it ready and bring it to you soon so you can unlock it with payment, as we are setting it up and waiting for our PAN card details which will take a few days.";

export function resolveBookAccessState(book) {
    if (!book || typeof book !== "object") {
        return { isPremium: false, isPaid: false, isFree: true, price: 0, accessType: "free" };
    }

    const rawPriceValue = book.price !== undefined && book.price !== null && String(book.price).trim() !== ""
        ? Number(book.price)
        : NaN;
    const hasPositivePrice = Number.isFinite(rawPriceValue) && rawPriceValue > 0;
    const hasExplicitZeroPrice = book.price === 0 || book.price === "0" || (Number.isFinite(rawPriceValue) && rawPriceValue === 0);

    const types = [book.type, book.bookType, book.accessType]
        .map(value => String(value || "").trim().toLowerCase())
        .filter(Boolean);
    const hasExplicitFreeType = types.includes("free");
    const hasExplicitPremiumType = types.some(type => type === "premium" || type === "paid");

    const hasExplicitFreeFlag = book.isPaid === false || book.isPremium === false;
    const hasExplicitPremiumFlag = book.isPaid === true || book.isPremium === true;

    const tags = Array.isArray(book.tags) ? book.tags : [];
    const hasExplicitPremiumTag = tags.some(tag => /\b(?:premium|paid)\b/i.test(String(tag || "")));

    if (hasExplicitFreeFlag && !(book.isPaid === true && book.isPremium === true && hasPositivePrice)) {
        return { isPremium: false, isPaid: false, isFree: true, price: 0, accessType: "free" };
    }
    if (hasExplicitFreeType && !hasExplicitPremiumFlag) {
        return { isPremium: false, isPaid: false, isFree: true, price: 0, accessType: "free" };
    }
    if (hasExplicitZeroPrice && !hasExplicitPremiumFlag && !hasExplicitPremiumType) {
        return { isPremium: false, isPaid: false, isFree: true, price: 0, accessType: "free" };
    }

    const isPremium = Boolean(
        hasExplicitPremiumFlag ||
        hasExplicitPremiumType ||
        hasPositivePrice ||
        hasExplicitPremiumTag
    );
    const price = isPremium ? (hasPositivePrice ? rawPriceValue : 49) : 0;

    return {
        isPremium,
        isPaid: isPremium,
        isFree: !isPremium,
        price,
        accessType: isPremium ? "premium" : "free"
    };
}

export function isPremiumBook(book) {
    return resolveBookAccessState(book).isPremium;
}

export function showPremiumBookUnavailableModal() {
    if (typeof document === "undefined") return null;

    const existing = document.getElementById("nuqtha-premium-book-unavailable");
    if (existing) {
        if (!existing.open) existing.showModal?.();
        existing.querySelector("button")?.focus();
        return existing;
    }

    const dialog = document.createElement("dialog");
    dialog.id = "nuqtha-premium-book-unavailable";
    dialog.className = "book-unavailable-dialog";

    const heading = document.createElement("h2");
    heading.className = "book-unavailable-dialog-title";
    heading.textContent = "Premium Book";

    const message = document.createElement("p");
    message.className = "book-unavailable-dialog-message";
    message.textContent = PREMIUM_BOOK_UNAVAILABLE_MESSAGE;

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "book-unavailable-dialog-close";
    closeButton.textContent = "Close";
    const closeDialog = () => {
        if (typeof dialog.close === "function" && dialog.open) dialog.close();
        else dialog.remove();
    };
    closeButton.addEventListener("click", closeDialog);

    dialog.setAttribute("aria-labelledby", `${dialog.id}-title`);
    dialog.setAttribute("aria-describedby", `${dialog.id}-message`);
    heading.id = `${dialog.id}-title`;
    message.id = `${dialog.id}-message`;
    dialog.append(heading, message, closeButton);
    dialog.addEventListener("click", event => {
        if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener("close", () => dialog.remove(), { once: true });

    document.body.append(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    closeButton.focus();
    return dialog;
}
