/**
 * Cloud TTS Reader - First-visit auth gate & 4-step interactive onboarding guide
 */
import { translations } from './i18n.js';
import { openLayer, closeLayer } from './layer-history.js';

const TOTAL_STEPS = 4;
const TOUR_STOPS = [
    { id: 'add', selectors: ['#discovery-add-btn', '#upload-book-btn', '#shelf-empty-add'], titleKey: 'ob-tour-add-title', descKey: 'ob-tour-add-desc' },
    { id: 'search', selectors: ['#discovery-search', '#header-search-btn'], titleKey: 'ob-tour-search-title', descKey: 'ob-tour-search-desc' },
    { id: 'nav', selectors: ['#mobile-menu-btn', '#sidebar-tabs', '#reader-toc-toggle-btn'], titleKey: 'ob-tour-nav-title', descKey: 'ob-tour-nav-desc' },
    { id: 'player', selectors: ['#media-player', '#play-btn'], titleKey: 'ob-tour-player-title', descKey: 'ob-tour-player-desc' },
    { id: 'settings', selectors: ['#settings-btn', '#reader-settings-btn'], titleKey: 'ob-tour-settings-title', descKey: 'ob-tour-settings-desc' },
    { id: 'account', selectors: ['#auth-btn'], titleKey: 'ob-tour-account-title', descKey: 'ob-tour-account-desc' },
];
const POPUP_DISMISSED = new Set([
    'auth/popup-closed-by-user',
    'auth/cancelled-popup-request',
    'auth/user-cancelled'
]);
const SHELL_IDS = ['app-header', 'app-main', 'media-player-shell'];

function getFocusable(container) {
    if (!container) return [];
    const selector = [
        'button:not([disabled])',
        '[href]',
        'input:not([disabled])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])'
    ].join(', ');
    return [...container.querySelectorAll(selector)].filter(el => (
        !el.hidden
        && !el.closest('[hidden], .hidden')
        && el.getClientRects().length > 0
    ));
}

function trapFocus(container, event) {
    const focusables = getFocusable(container);
    if (!focusables.length) {
        event.preventDefault();
        return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!container.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
        return;
    }
    if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
    } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
    }
}

function isEditableTarget(target) {
    if (!(target instanceof Element)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function findVisibleTarget(selectors) {
    if (!Array.isArray(selectors)) return null;
    for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || !(parseFloat(style.opacity) > 0)) {
            continue;
        }
        return el;
    }
    return null;
}

function resolveTourStops() {
    const resolved = [];
    for (const stop of TOUR_STOPS) {
        const targetEl = findVisibleTarget(stop.selectors);
        if (targetEl) {
            resolved.push({ stop, targetEl });
        }
    }
    return resolved;
}

export function createOnboardingController({ sessions, onError, getLang, setLang, onCompleteOnboarding } = {}) {
    const authModal = document.getElementById('onboarding-auth-modal');
    const guideModal = document.getElementById('onboarding-guide-modal');
    const googleBtn = document.getElementById('onboarding-google-btn');
    const googleLabel = document.getElementById('onboarding-google-label');
    const authError = document.getElementById('onboarding-auth-error');
    const previewGuideBtn = document.getElementById('onboarding-preview-guide-btn');
    const langViBtn = document.getElementById('onboarding-lang-vi');
    const langEnBtn = document.getElementById('onboarding-lang-en');

    const guideScrim = document.getElementById('onboarding-guide-scrim');
    const guideGreeting = document.getElementById('onboarding-guide-greeting');
    const stepCounter = document.getElementById('onboarding-step-counter');
    const guideCloseBtn = document.getElementById('onboarding-guide-close');
    const stepTabs = document.getElementById('onboarding-step-tabs');
    const guideSlides = document.getElementById('onboarding-guide-slides');
    const guideSkipBtn = document.getElementById('onboarding-guide-skip');
    const guidePrevBtn = document.getElementById('onboarding-guide-prev');
    const guideNextBtn = document.getElementById('onboarding-guide-next');
    const guideTourBtn = document.getElementById('onboarding-guide-tour-btn');
    const guideDoneBtn = document.getElementById('onboarding-guide-done');

    const tourModal = document.getElementById('onboarding-tour');
    const tourScrim = document.getElementById('onboarding-tour-scrim');
    const tourSpotlight = document.getElementById('onboarding-tour-spotlight');
    const tourCard = document.getElementById('onboarding-tour-card');
    const tourCounter = document.getElementById('onboarding-tour-counter');
    const tourCloseBtn = document.getElementById('onboarding-tour-close');
    const tourTitle = document.getElementById('onboarding-tour-title');
    const tourDesc = document.getElementById('onboarding-tour-desc');
    const tourDots = document.getElementById('onboarding-tour-dots');
    const tourSkipBtn = document.getElementById('onboarding-tour-skip');
    const tourPrevBtn = document.getElementById('onboarding-tour-prev');
    const tourNextBtn = document.getElementById('onboarding-tour-next');
    const tourDoneBtn = document.getElementById('onboarding-tour-done');

    let currentUser = null;
    let greetingUser = null;
    const completedUids = new Set();
    const promptedUids = new Set();
    let authGateOpen = false;
    let guideOpen = false;
    let guideMode = 'manual';
    let stepIndex = 0;
    let signingIn = false;
    let previousFocus = null;

    let tourOpen = false;
    let tourIndex = 0;
    let tourStops = [];
    let tourPreviousFocus = null;
    let tourRestoresAuthGate = false;
    let tourRepositionRaf = 0;
    let tourSettleRaf = 0;
    let tourSettleTimer = 0;
    let tourListenersAttached = false;

    function resolveLang() {
        const lang = typeof getLang === 'function' ? getLang() : 'en';
        return lang === 'vi' ? 'vi' : 'en';
    }

    function t(key) {
        const lang = resolveLang();
        return translations[lang]?.[key] || translations.en?.[key] || key;
    }

    function setShellInert(isInert) {
        for (const id of SHELL_IDS) {
            const el = document.getElementById(id);
            if (!el) continue;
            if (isInert) {
                el.setAttribute('inert', '');
                el.setAttribute('aria-hidden', 'true');
            } else {
                el.removeAttribute('inert');
                el.removeAttribute('aria-hidden');
            }
        }
    }

    function syncShellInert() {
        setShellInert((authGateOpen && !tourRestoresAuthGate) || guideOpen);
    }

    function setAuthError(message) {
        if (!authError) return;
        if (!message) {
            authError.textContent = '';
            authError.hidden = true;
            return;
        }
        authError.textContent = message;
        authError.hidden = false;
    }

    function syncLanguage() {
        const lang = resolveLang();
        langViBtn?.setAttribute('aria-pressed', String(lang === 'vi'));
        langEnBtn?.setAttribute('aria-pressed', String(lang === 'en'));

        if (googleLabel) {
            googleLabel.textContent = signingIn ? t('ob-signin-loading') : t('ob-signin-cta');
        }

        if (guideGreeting) {
            if (guideMode === 'welcome') {
                const rawName = greetingUser?.displayName || greetingUser?.email?.split('@')[0] || '';
                const name = String(rawName).trim();
                guideGreeting.textContent = name
                    ? t('ob-guide-greeting-welcome').replace('{name}', name)
                    : t('ob-guide-greeting-manual');
            } else if (guideMode === 'preview') {
                guideGreeting.textContent = t('ob-guide-greeting-preview');
            } else {
                guideGreeting.textContent = t('ob-guide-greeting-manual');
            }
        }

        if (guideDoneBtn) {
            const isPreviewSignedOut = guideMode === 'preview' && !currentUser;
            guideDoneBtn.textContent = isPreviewSignedOut
                ? t('ob-guide-done-preview')
                : t('ob-guide-done');
        }

        if (tourOpen) {
            renderTourStep();
        }
    }

    function goToStep(nextIndex) {
        const clamped = Math.max(0, Math.min(TOTAL_STEPS - 1, Number.isFinite(nextIndex) ? Math.trunc(nextIndex) : 0));
        stepIndex = clamped;

        if (guideSlides) {
            guideSlides.querySelectorAll('.ob-slide, [data-ob-slide]').forEach((slide, idx) => {
                const raw = slide.getAttribute('data-ob-slide');
                const slideIdx = raw !== null ? Number(raw) : idx;
                slide.hidden = slideIdx !== stepIndex;
            });
            guideSlides.scrollTop = 0;
        }

        if (stepTabs) {
            stepTabs.querySelectorAll('.ob-step-tab, [data-ob-step]').forEach((tab, idx) => {
                const raw = tab.getAttribute('data-ob-step');
                const tabIdx = raw !== null ? Number(raw) : idx;
                const isActive = tabIdx === stepIndex;
                tab.setAttribute('aria-selected', String(isActive));
                tab.tabIndex = isActive ? 0 : -1;
                tab.classList.toggle('is-active', isActive);
                tab.classList.toggle('is-done', tabIdx < stepIndex);
            });
        }

        if (stepCounter) {
            stepCounter.textContent = `${stepIndex + 1} / ${TOTAL_STEPS}`;
        }

        if (guidePrevBtn) {
            guidePrevBtn.disabled = stepIndex === 0;
        }

        const isLast = stepIndex === TOTAL_STEPS - 1;
        guideNextBtn?.classList.toggle('hidden', isLast);
        guideDoneBtn?.classList.toggle('hidden', !isLast);
        guideTourBtn?.classList.toggle('hidden', !(isLast && guideMode !== 'preview'));
    }

    function clearTourTimers() {
        if (tourRepositionRaf) {
            cancelAnimationFrame(tourRepositionRaf);
            tourRepositionRaf = 0;
        }
        if (tourSettleRaf) {
            cancelAnimationFrame(tourSettleRaf);
            tourSettleRaf = 0;
        }
        if (tourSettleTimer) {
            clearTimeout(tourSettleTimer);
            tourSettleTimer = 0;
        }
    }

    function positionTour(targetEl) {
        if (!targetEl || !tourSpotlight || !tourCard) return;
        const rect = targetEl.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const pad = 6;

        const spotLeft = Math.max(2, rect.left - pad);
        const spotTop = Math.max(2, rect.top - pad);
        const spotRight = Math.min(vw - 2, rect.right + pad);
        const spotBottom = Math.min(vh - 2, rect.bottom + pad);
        const spotW = Math.max(0, spotRight - spotLeft);
        const spotH = Math.max(0, spotBottom - spotTop);

        tourSpotlight.style.top = `${Math.round(spotTop)}px`;
        tourSpotlight.style.left = `${Math.round(spotLeft)}px`;
        tourSpotlight.style.width = `${Math.round(spotW)}px`;
        tourSpotlight.style.height = `${Math.round(spotH)}px`;

        const cardRect = tourCard.getBoundingClientRect();
        const cardW = cardRect.width || 320;
        const cardH = cardRect.height || 200;
        const gap = 14;
        const margin = 12;

        let top;
        let placement;
        if (vh - rect.bottom - gap >= cardH + margin) {
            top = rect.bottom + gap;
            placement = 'bottom';
        } else if (rect.top - gap >= cardH + margin) {
            top = rect.top - gap - cardH;
            placement = 'top';
        } else {
            top = Math.max(margin, Math.min(Math.max(margin, vh - cardH - margin), (vh - cardH) / 2));
            placement = 'center';
        }

        const centeredLeft = rect.left + rect.width / 2 - cardW / 2;
        const left = Math.max(margin, Math.min(Math.max(margin, vw - cardW - margin), centeredLeft));

        tourCard.dataset.placement = placement;
        tourCard.style.top = `${Math.round(top)}px`;
        tourCard.style.left = `${Math.round(left)}px`;
    }

    function handleTourViewportChange() {
        if (!tourOpen || tourRepositionRaf) return;
        tourRepositionRaf = requestAnimationFrame(() => {
            tourRepositionRaf = 0;
            if (!tourOpen) return;
            const entry = tourStops[tourIndex];
            if (entry?.targetEl?.isConnected) {
                positionTour(entry.targetEl);
            }
        });
    }

    function attachTourListeners() {
        if (tourListenersAttached) return;
        window.addEventListener('resize', handleTourViewportChange, { passive: true });
        window.addEventListener('scroll', handleTourViewportChange, { passive: true, capture: true });
        tourListenersAttached = true;
    }

    function detachTourListeners() {
        if (!tourListenersAttached) return;
        window.removeEventListener('resize', handleTourViewportChange);
        window.removeEventListener('scroll', handleTourViewportChange, true);
        tourListenersAttached = false;
    }

    function renderTourStep() {
        if (!tourStops.length) return;
        tourIndex = Math.max(0, Math.min(tourStops.length - 1, tourIndex));
        const current = tourStops[tourIndex];
        if (!current) return;
        const { stop, targetEl } = current;

        if (tourCounter) {
            tourCounter.textContent = `${tourIndex + 1} / ${tourStops.length}`;
        }
        if (tourTitle) {
            tourTitle.textContent = t(stop.titleKey);
        }
        if (tourDesc) {
            tourDesc.textContent = t(stop.descKey);
        }

        if (tourDots) {
            tourDots.textContent = '';
            tourStops.forEach((_, idx) => {
                const dot = document.createElement('span');
                dot.className = 'ob-tour__dot';
                if (idx === tourIndex) dot.classList.add('is-active');
                else if (idx < tourIndex) dot.classList.add('is-done');
                tourDots.appendChild(dot);
            });
        }

        if (tourPrevBtn) {
            tourPrevBtn.disabled = tourIndex === 0;
        }

        const isLast = tourIndex === tourStops.length - 1;
        tourNextBtn?.classList.toggle('hidden', isLast);
        tourDoneBtn?.classList.toggle('hidden', !isLast);

        const reducedMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        try {
            targetEl.scrollIntoView({
                behavior: reducedMotion ? 'auto' : 'smooth',
                block: 'nearest',
                inline: 'nearest'
            });
        } catch (_) {
            targetEl.scrollIntoView();
        }

        positionTour(targetEl);
        if (tourSettleRaf) {
            cancelAnimationFrame(tourSettleRaf);
            tourSettleRaf = 0;
        }
        if (tourSettleTimer) {
            clearTimeout(tourSettleTimer);
            tourSettleTimer = 0;
        }
        tourSettleRaf = requestAnimationFrame(() => {
            tourSettleRaf = 0;
            if (tourOpen && tourStops[tourIndex]?.targetEl === targetEl) {
                positionTour(targetEl);
            }
        });
        tourSettleTimer = window.setTimeout(() => {
            tourSettleTimer = 0;
            if (tourOpen && tourStops[tourIndex]?.targetEl === targetEl) {
                positionTour(targetEl);
            }
        }, 220);
    }

    function stepTour(delta) {
        if (!tourOpen || !tourStops.length) return;
        const next = Math.max(0, Math.min(tourStops.length - 1, tourIndex + delta));
        if (next === tourIndex) return;
        tourIndex = next;
        renderTourStep();
        if (tourIndex === tourStops.length - 1 && document.activeElement === tourNextBtn) {
            tourDoneBtn?.focus({ preventScroll: true });
        } else if (tourIndex === 0 && document.activeElement === tourPrevBtn) {
            (tourStops.length <= 1 ? tourDoneBtn : tourNextBtn)?.focus({ preventScroll: true });
        }
    }

    function startTour({ previewBackdrop = false } = {}) {
        if (!tourModal) return false;
        if (tourOpen) {
            tourIndex = 0;
            renderTourStep();
            return true;
        }

        tourPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

        if (guideOpen) {
            closeGuide({ markSeen: guideMode === 'welcome', restoreFocus: false });
        }

        let hidAuthGate = false;
        if (authGateOpen && previewBackdrop) {
            tourRestoresAuthGate = true;
            hidAuthGate = true;
            authModal?.classList.add('hidden');
            syncShellInert();
        }

        const resolved = resolveTourStops();
        if (resolved.length === 0) {
            if (hidAuthGate) {
                tourRestoresAuthGate = false;
                if (!currentUser) {
                    authModal?.classList.remove('hidden');
                    syncShellInert();
                }
            }
            return false;
        }

        tourStops = resolved;
        tourOpen = true;
        tourIndex = 0;
        document.body.dataset.tourOpen = 'true';
        tourModal.classList.remove('hidden');
        syncShellInert();
        openLayer('onboarding-tour', () => {
            closeTour();
        });
        attachTourListeners();
        renderTourStep();

        requestAnimationFrame(() => {
            if (!tourOpen) return;
            const focusTarget = tourStops.length <= 1 ? tourDoneBtn : tourNextBtn;
            focusTarget?.focus({ preventScroll: true });
        });

        return true;
    }

    function closeTour({ restoreFocus = true } = {}) {
        if (!tourOpen) return;
        const restoreTarget = tourPreviousFocus;
        const shouldRestoreAuthGate = tourRestoresAuthGate;
        tourPreviousFocus = null;
        tourRestoresAuthGate = false;
        tourOpen = false;
        tourModal?.classList.add('hidden');
        delete document.body.dataset.tourOpen;
        detachTourListeners();
        clearTourTimers();
        closeLayer('onboarding-tour');

        if (shouldRestoreAuthGate) {
            if (!currentUser) {
                authModal?.classList.remove('hidden');
            }
            syncShellInert();
            return;
        }

        if (currentUser?.uid) {
            notifyOnboardingCompleted(currentUser.uid);
        }

        syncShellInert();
        if (restoreFocus && restoreTarget?.isConnected) {
            restoreTarget.focus({ preventScroll: true });
        }
    }

    function openAuthGate() {
        if (!authModal) return;
        const wasOpen = authGateOpen;
        authGateOpen = true;
        authModal.classList.remove('hidden');
        document.body.dataset.authGate = 'open';
        syncShellInert();
        openLayer('onboarding-auth', () => false);
        syncLanguage();
        if (!wasOpen && !guideOpen) {
            requestAnimationFrame(() => {
                if (authGateOpen && !guideOpen) {
                    googleBtn?.focus({ preventScroll: true });
                }
            });
        }
    }

    function closeAuthGate() {
        authGateOpen = false;
        authModal?.classList.add('hidden');
        delete document.body.dataset.authGate;
        setAuthError('');
        closeLayer('onboarding-auth');
        syncShellInert();
    }

    function openGuide({ mode = 'manual', user = currentUser } = {}) {
        if (!guideModal) return;
        if (!guideOpen) {
            previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }
        guideMode = mode === 'welcome' || mode === 'preview' ? mode : 'manual';
        greetingUser = user ?? currentUser;
        guideOpen = true;
        guideModal.classList.remove('hidden');
        document.body.dataset.guideOpen = 'true';
        syncShellInert();
        openLayer('onboarding-guide', () => {
            closeGuide();
        });
        syncLanguage();
        goToStep(0);
        requestAnimationFrame(() => {
            if (guideOpen) {
                (guideCloseBtn || stepTabs?.querySelector('[aria-selected="true"]'))?.focus({ preventScroll: true });
            }
        });
    }

    function notifyOnboardingCompleted(uid) {
        if (!uid || completedUids.has(uid)) return;
        completedUids.add(uid);
        onCompleteOnboarding?.(uid);
    }

    function closeGuide({ markSeen = true, restoreFocus = true } = {}) {
        if (!guideOpen) return;
        const closedMode = guideMode;
        const restoreTarget = previousFocus;
        previousFocus = null;
        guideOpen = false;
        guideModal?.classList.add('hidden');
        delete document.body.dataset.guideOpen;
        closeLayer('onboarding-guide');

        if (markSeen && closedMode === 'welcome' && currentUser?.uid) {
            notifyOnboardingCompleted(currentUser.uid);
        }

        syncShellInert();

        if (!restoreFocus) return;

        if (closedMode === 'preview' && !currentUser && authGateOpen) {
            (previewGuideBtn || googleBtn)?.focus({ preventScroll: true });
            return;
        }
        if (restoreTarget?.isConnected) {
            restoreTarget.focus({ preventScroll: true });
        }
    }

    function triggerGoogleSignIn() {
        if (signingIn || !sessions?.add) return;
        const fromPreview = guideOpen && guideMode === 'preview' && !currentUser;
        signingIn = true;
        if (googleBtn) {
            googleBtn.dataset.state = 'loading';
            googleBtn.disabled = true;
            googleBtn.setAttribute('aria-busy', 'true');
        }
        if (fromPreview && guideDoneBtn) {
            guideDoneBtn.disabled = true;
            guideDoneBtn.setAttribute('aria-busy', 'true');
        }
        setAuthError('');
        syncLanguage();

        let signInPromise;
        try {
            signInPromise = Promise.resolve(sessions.add());
        } catch (err) {
            signInPromise = Promise.reject(err);
        }

        return signInPromise.catch((err) => {
            if (POPUP_DISMISSED.has(err?.code)) return;
            const detail = err?.message || String(err || '');
            const message = detail ? `${t('ob-signin-error')}: ${detail}` : t('ob-signin-error');
            setAuthError(message);
            if (fromPreview && guideOpen && !currentUser) {
                closeGuide({ markSeen: false });
            }
            onError?.(message);
        }).finally(() => {
            signingIn = false;
            if (googleBtn) {
                delete googleBtn.dataset.state;
                googleBtn.disabled = false;
                googleBtn.removeAttribute('aria-busy');
            }
            if (guideDoneBtn) {
                guideDoneBtn.disabled = false;
                guideDoneBtn.removeAttribute('aria-busy');
            }
            syncLanguage();
        });
    }

    function onAuthSettled(user) {
        const previousUid = currentUser?.uid || null;
        currentUser = user || null;
        if (!currentUser) {
            if (tourOpen && !tourRestoresAuthGate) {
                closeTour({ restoreFocus: false });
            }
            if (guideOpen && guideMode !== 'preview') {
                closeGuide({ markSeen: false });
            }
            openAuthGate();
            return;
        }
        if (previousUid && previousUid !== currentUser.uid) {
            if (tourOpen) closeTour({ restoreFocus: false });
            if (guideOpen) closeGuide({ markSeen: false, restoreFocus: false });
        }
        if (guideOpen && guideMode === 'preview') {
            closeGuide({ markSeen: false });
        }
        closeAuthGate();
    }

    function onAccountOnboardingStatus({ uid, onboardingCompleted, user } = {}) {
        if (!uid || currentUser?.uid !== uid) return;
        if (onboardingCompleted === true) {
            completedUids.add(uid);
            return;
        }
        if (onboardingCompleted === false && !completedUids.has(uid) && !promptedUids.has(uid)) {
            promptedUids.add(uid);
            openGuide({ mode: 'welcome', user: user || currentUser });
        }
    }

    function getState() {
        return {
            authGateOpen,
            guideOpen,
            tourOpen,
            guideMode,
            stepIndex,
            tourIndex,
            tourTotal: tourStops.length,
            hasUser: !!currentUser
        };
    }

    googleBtn?.addEventListener('click', () => {
        void triggerGoogleSignIn();
    });

    previewGuideBtn?.addEventListener('click', () => {
        openGuide({ mode: 'preview', user: null });
    });

    langViBtn?.addEventListener('click', () => {
        setLang?.('vi');
        syncLanguage();
    });

    langEnBtn?.addEventListener('click', () => {
        setLang?.('en');
        syncLanguage();
    });

    guideCloseBtn?.addEventListener('click', () => closeGuide());
    guideScrim?.addEventListener('click', () => closeGuide());
    guideSkipBtn?.addEventListener('click', () => closeGuide());
    guidePrevBtn?.addEventListener('click', () => goToStep(stepIndex - 1));
    guideNextBtn?.addEventListener('click', () => goToStep(stepIndex + 1));
    guideTourBtn?.addEventListener('click', () => {
        startTour();
    });

    tourScrim?.addEventListener('click', () => closeTour());
    tourCloseBtn?.addEventListener('click', () => closeTour());
    tourSkipBtn?.addEventListener('click', () => closeTour());
    tourDoneBtn?.addEventListener('click', () => closeTour());
    tourPrevBtn?.addEventListener('click', () => stepTour(-1));
    tourNextBtn?.addEventListener('click', () => stepTour(1));

    guideDoneBtn?.addEventListener('click', () => {
        if (guideMode === 'preview' && !currentUser) {
            void triggerGoogleSignIn();
            return;
        }
        closeGuide();
    });

    stepTabs?.addEventListener('click', (event) => {
        const btn = event.target instanceof Element ? event.target.closest('[data-ob-step]') : null;
        if (!btn || !stepTabs.contains(btn)) return;
        const idx = Number(btn.getAttribute('data-ob-step'));
        if (Number.isFinite(idx)) goToStep(idx);
    });

    document.addEventListener('keydown', (event) => {
        if (tourOpen) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeTour();
                return;
            }
            if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !isEditableTarget(event.target)) {
                event.preventDefault();
                event.stopPropagation();
                stepTour(event.key === 'ArrowRight' ? 1 : -1);
                return;
            }
            if (event.key === 'Tab') {
                trapFocus(tourCard, event);
            }
            return;
        }

        if (guideOpen) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeGuide();
                return;
            }
            if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !isEditableTarget(event.target)) {
                event.preventDefault();
                event.stopPropagation();
                goToStep(stepIndex + (event.key === 'ArrowRight' ? 1 : -1));
                return;
            }
            if (event.key === 'Tab') {
                trapFocus(guideModal, event);
            }
            return;
        }

        if (authGateOpen) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (event.key === 'Tab') {
                trapFocus(authModal, event);
            }
        }
    }, true);

    syncLanguage();
    goToStep(0);

    if (typeof window !== 'undefined') {
        window.__novaOnboarding = {
            openGuide: (opts) => openGuide(opts),
            onAccountOnboardingStatus: (opts) => onAccountOnboardingStatus(opts),
            startTour: (opts) => startTour(opts),
            closeTour: (opts) => closeTour(opts),
            getState
        };
    }

    return {
        onAuthSettled,
        onAccountOnboardingStatus,
        openGuide,
        closeGuide,
        startTour,
        closeTour,
        syncLanguage,
        getState
    };
}
