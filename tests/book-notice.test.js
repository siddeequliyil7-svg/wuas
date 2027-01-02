import {
    isPremiumBook,
    resolveBookAccessState,
    PREMIUM_BOOK_UNAVAILABLE_MESSAGE,
    showPremiumBookUnavailableModal
} from "../js/book-notice.js";

const { describe, it } = window;
const { expect } = window.chai;

describe("Premium book availability notice", () => {
    it("uses the requested exact notice text", () => {
        expect(PREMIUM_BOOK_UNAVAILABLE_MESSAGE).to.equal(
            "It's currently unavailable. We will make it ready and bring it to you soon so you can unlock it with payment, as we are setting it up and waiting for our PAN card details which will take a few days."
        );
    });

    it("recognizes explicit paid metadata and treats free or unpriced books as free", () => {
        expect(isPremiumBook({ isPremium: true, price: 49 })).to.equal(true);
        expect(isPremiumBook({ isPaid: true })).to.equal(true);
        expect(isPremiumBook({ type: "PAID" })).to.equal(true);
        expect(isPremiumBook({ price: 25 })).to.equal(true);
        expect(isPremiumBook({ category: "Premium Book" })).to.equal(false);
        expect(isPremiumBook({ isPaid: false, isPremium: false, price: 0, category: "Premium Book" })).to.equal(false);
        expect(isPremiumBook({ category: "Study", price: 0 })).to.equal(false);
        expect(resolveBookAccessState({ category: "Books" })).to.deep.equal({
            isPremium: false,
            isPaid: false,
            isFree: true,
            price: 0,
            accessType: "free"
        });
    });

    it("shows the notice in a closable modal", () => {
        const dialog = showPremiumBookUnavailableModal();
        expect(dialog?.open).to.equal(true);
        expect(dialog.querySelector("#nuqtha-premium-book-unavailable-message").textContent)
            .to.equal(PREMIUM_BOOK_UNAVAILABLE_MESSAGE);
        dialog.close();
    });
});
