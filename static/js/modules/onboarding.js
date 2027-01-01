/**
 * Cloud TTS Reader - First-visit auth gate & 4-step interactive onboarding guide
 */
import { translations } from './i18n.js';
import { openLayer, closeLayer } from './layer-history.js';

export const GUIDE_SEEN_PREFIX = 'nova.onboarding.v1.seen.';
const TOTAL_STEPS = 4;
const POPUP_DISMISSED = new Set([
    'auth/popup-closed-by-user',
    'auth/cancelled-popup-request',
    'auth/user-cancelled'
]);
const SHELL_IDS = ['app-header', 'app-main', 'media-player-shell'];

function hasSeenGuide(uid) {
    if (!uid) return false;
    try {
        return localStorage.getItem(`${GUIDE_SEEN_PREFIX}${uid}`) === '1';
    } catch (_) {
        return false;
    }
}

function markGuideSeen(uid) {
    if (!uid) return;
    try {
        localStorage.setItem(`${GUIDE_SEEN_PREFIX}${uid}`, '1');
    } catch (_) {
        // Ignore storage quota or privacy-mode errors.
    }
}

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

export function createOnboardingController({ sessions, onError, getLang, setLang } = {}) {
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
    const guideDoneBtn = document.getElementById('onboarding-guide-done');

    let currentUser = null;
    let greetingUser = null;
    let authGateOpen = false;
    let guideOpen = false;
    let guideMode = 'manual';
    let stepIndex = 0;
    let signingIn = false;
    let previousFocus = null;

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
        setShellInert(authGateOpen || guideOpen);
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

    function closeGuide({ markSeen = true } = {}) {
        if (!guideOpen) return;
        const closedMode = guideMode;
        const restoreTarget = previousFocus;
        previousFocus = null;
        guideOpen = false;
        guideModal?.classList.add('hidden');
        delete document.body.dataset.guideOpen;
        closeLayer('onboarding-guide');

        if (markSeen && closedMode === 'welcome' && currentUser?.uid) {
            markGuideSeen(currentUser.uid);
        }

        syncShellInert();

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
        currentUser = user || null;
        if (!currentUser) {
            if (guideOpen && guideMode !== 'preview') {
                closeGuide({ markSeen: false });
            }
            openAuthGate();
            return;
        }
        if (guideOpen && guideMode === 'preview') {
            closeGuide({ markSeen: false });
        }
        closeAuthGate();
        if (!hasSeenGuide(currentUser.uid)) {
            openGuide({ mode: 'welcome', user: currentUser });
        }
    }

    function getState() {
        return {
            authGateOpen,
            guideOpen,
            guideMode,
            stepIndex,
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
            getState
        };
    }

    return {
        onAuthSettled,
        openGuide,
        closeGuide,
        syncLanguage,
        getState
    };
}
