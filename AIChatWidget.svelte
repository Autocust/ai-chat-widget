<script>
  import { onMount, tick, setContext, afterUpdate } from 'svelte';
  import { quintOut } from 'svelte/easing';
  import { marked } from 'marked';
  import { io } from 'socket.io-client';
  import { _ } from './i18n'; // Import the translation function
  import { addUtmParams, toSamePageAnchor } from './utils/url.js';
  import { chatState } from './utils/stores.js';
  import { normalizeGateQuestion, normalizeGateChoice, mergeGateContext } from './utils/gateQuestion.js';
  import { normalizeSuggestion, mergeSuggestionContext } from './utils/suggestion.js';
  import ChatButton from './components/ChatButton.svelte';
  import ChatHeader from './components/ChatHeader.svelte';
  import Messages from './components/Messages.svelte';
  import QuickReplies from './components/QuickReplies.svelte';
  import ChatInput from './components/ChatInput.svelte';
  import ChatFooter from './components/ChatFooter.svelte';
  import DateSeparator from './components/DateSeparator.svelte';

  // --- Props ---
  export let title = null;
  export let apiUrl;
  export let initialMessage = null;
  export let buttonIcon = '💬';
  export let ctaText = null;
  export let position = 'bottom-right';
  export let openInNewTab = true;
  export let enableUTM = true;
  export let startOpen = false;
  export let fullScreen = false;
  export let isDemo = false;
  export let closable = true;
  export let theme = 'light';
  export let userMessageBgColor = '#e0e0e0';
  export let userMessageTextColor = '#000000';
  export let assistantMessageBgColor = '#f8f8f8';
  export let assistantMessageTextColor = '#000000';
  export let humanAgentMessageBgColor = '#e0e0e0';
  export let humanAgentMessageTextColor = '#000000';
  export let chatButtonBgColor = '#000000';
  export let chatButtonTextColor = '#ffffff';
  export let ctaButtonBgColor = '#f8f8f8';
  export let ctaButtonTextColor = '#000000';
  export let ctaButtonHoverBgColor = null;
  export let ctaButtonHoverTextColor = null;
  export let headerBgColor = null;
  export let headerTextColor = null;
  export let footerText = null;
  export let showPoweredBy = true;
  export let agentId = 'xyz';
  export let context = null;
  export let identity = null;
  export let cms = '';
  export let persistentSession = false;
  export let sessionExpiration = 24;
  export let userMessageIcon = null; // user message icon URL
  export let assistantMessageIcon = null; // assistant message icon URL
  export let humanAgentMessageIcon = null; // human agent message icon URL
  export let buttonImageUrl = null; // custom button image URL
  export let buttonOverlayText = null;
  export let buttonOverlayDelay = 5000;
  export let predefinedQuestions = [];
  export let gateQuestion = null;
  export let width = '340px';
  export let height = '485px';
  export let fontSize = '16px';
  export let zIndex = 1000;
  export let customCSS = '';
  // Opt-in: put the message text in the autocust:messageSent / messageReceived events
  export let emitMessageText = false;
  
  setContext('widgetConfig', {
    title,
    apiUrl,
    initialMessage,
    buttonIcon,
    ctaText,
    position,
    openInNewTab,
    enableUTM,
    startOpen,
    fullScreen,
    isDemo,
    closable,
    theme,
    userMessageBgColor,
    userMessageTextColor,
    assistantMessageBgColor,
    assistantMessageTextColor,
    humanAgentMessageBgColor,
    humanAgentMessageTextColor,
    chatButtonBgColor,
    chatButtonTextColor,
    ctaButtonBgColor,
    ctaButtonTextColor,
    ctaButtonHoverBgColor,
    ctaButtonHoverTextColor,
    headerBgColor,
    headerTextColor,
    footerText,
    showPoweredBy,
    agentId,
    context,
    identity,
    cms,
    persistentSession,
    sessionExpiration,
    userMessageIcon,
    assistantMessageIcon,
    humanAgentMessageIcon,
    buttonImageUrl,
    buttonOverlayText,
    buttonOverlayDelay,
    predefinedQuestions,
    width,
    height,
    fontSize,
    zIndex,
    customCSS,
  });
  
  // --- Reactive variables for props with translatable defaults ---  $: displayTitle = title ?? $_('widget.title');
  $: displayInitialMessage = initialMessage ?? $_('widget.initialMessage');
  $: displayCtaText = ctaText ?? $_('widget.ctaText');
  $: displayFooterText = footerText ?? $_('widget.footerText');

  // --- Internal State -- -
  let widgetElement;
  let messagesComponent;
  let chatInputComponent;
  let customStyleElement;
  let currentAssistantMessage = '';
  let isHumanAgentActive = false;
  let isStreamingMessage = false;
  let streamingSender = null;
  let pendingAutoSendMessage = null;
  let socket;
  let wsConnected = false;

  function getCustomStyleHost() {
    if (!widgetElement) return null;
    const rootNode = widgetElement.getRootNode ? widgetElement.getRootNode() : null;
    if (typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot) {
      return rootNode;
    }
    return widgetElement;
  }

  function applyCustomStyles(css) {
    const trimmed = typeof css === 'string' ? css.trim() : '';
    if (!trimmed) {
      removeCustomStyles();
      return;
    }
    const host = getCustomStyleHost();
    if (!host || typeof document === 'undefined') return;
    if (!customStyleElement) {
      customStyleElement = document.createElement('style');
      customStyleElement.setAttribute('data-ai-chat-widget-custom-style', '');
    }
    if (customStyleElement.parentNode !== host) {
      customStyleElement.parentNode?.removeChild(customStyleElement);
      host.appendChild(customStyleElement);
    }
    customStyleElement.textContent = css;
  }

  function removeCustomStyles() {
    if (customStyleElement?.parentNode) {
      customStyleElement.parentNode.removeChild(customStyleElement);
    }
    customStyleElement = null;
  }

  function grow(node, { duration = 300, origin = 'center' }) {
    return {
      duration,
      css: t => {
        const eased = quintOut(t);
        return `
          transform-origin: ${origin};
          transform: scale(${eased});
          opacity: ${eased};
        `;
      }
    };
  }

  let sessionId = getSessionIdFromCookie() || generateUUID();
  let lockedViewportHeight = null;
  let lockedViewportWidth = null;

  function measureViewportHeight() {
    if (typeof window === 'undefined') return 0;
    return (
      window.innerHeight ||
      document.documentElement?.clientHeight ||
      window.visualViewport?.height ||
      window.screen?.height ||
      0
    );
  }

  function updateViewportHeight() {
    if (typeof window === 'undefined' || !widgetElement) return;
    if (lockedViewportHeight === null) {
      lockedViewportHeight = measureViewportHeight();
      lockedViewportWidth = window.innerWidth;
    }
    if (lockedViewportHeight) {
      widgetElement.style.setProperty('--chat-viewport-height', `${lockedViewportHeight}px`);
    }
  }

  // Soft keyboard (iOS): the layout viewport keeps its height and Safari scrolls it,
  // so follow the visual viewport to keep header and messages on screen.
  const KEYBOARD_MIN_SHRINK = 150;

  function syncVisualViewport() {
    if (typeof window === 'undefined' || !widgetElement || !fullScreen) return;
    const vv = window.visualViewport;
    if (!vv || !lockedViewportHeight) return;
    // A width change is a rotation (not the keyboard): measure the height again
    if (window.innerWidth !== lockedViewportWidth) {
      lockedViewportHeight = measureViewportHeight();
      lockedViewportWidth = window.innerWidth;
    }
    const keyboardOpen = lockedViewportHeight - vv.height > KEYBOARD_MIN_SHRINK;
    widgetElement.style.setProperty(
      '--chat-viewport-height',
      `${keyboardOpen ? vv.height : lockedViewportHeight}px`
    );
    widgetElement.style.setProperty(
      '--chat-viewport-offset-top',
      `${keyboardOpen ? vv.offsetTop : 0}px`
    );
  }

  $: transitionOrigin = position.replace('-', ' ');

  $: hasUserSentMessage = $chatState.messages.some(m => m.sender === 'user');

  // --- Gate question (opt-in): a fixed question with buttons that must be answered first ---
  $: gate = normalizeGateQuestion(gateQuestion);
  let gateChoice = null; // { id, label, reply, question, context? }
  $: gatePending = !!gate && !gateChoice && !hasUserSentMessage;
  $: mobileFontSize = fontSize;

  // --- Demo Content ---
  $: demoInitialMessage = $_('demo.initialMessage');
  $: demoUserMessage = $_('demo.userMessage');
  $: demoAssistantReplyText = $_('demo.botReply');
  $: demoHumanAgentReply = $_('demo.humanAgentReply');
  $: demoCta = { text: $_('demo.ctaText'), url: "#product-xyz" };
  const demoProducts = [
    { id: 1, name: "Comfort Running Shoe", price: 89.99, regular_price: 110.00, image: "https://placehold.co/600x400", url: "#product-1", brand: "Brand A" },
    { id: 2, name: "Lightweight Pro Shoe", price: 120.00, regular_price: 120.00, image: "https://placehold.co/600x400", url: "#product-2", brand: "Brand B" },
    { id: 3, name: "Trail Max Shoe", price: 99.50, regular_price: 130.00, image: "https://placehold.co/600x400", url: "#product-3", brand: "Brand A" },
  ];
  // --- End Demo Content ---

  const renderer = new marked.Renderer();
  renderer.link = function(href, title, text) {
    // marked >= 13 passes the link token as the first argument
    const anchor = toSamePageAnchor(href?.href);
    if (anchor) {
      return marked.Renderer.prototype.link.call(this, { ...href, href: anchor }, title, text);
    }
    const link = marked.Renderer.prototype.link.call(this, href, title, text);
    if (openInNewTab) {
      return link.replace('<a ', '<a target="_blank" ');
    }
    return link.replace('<a ', '<a target="_self" ');
  };
  marked.setOptions({ renderer, sanitize: false });

  const MAX_SESSION_EXPIRATION_HOURS = 24;

  function getEffectiveSessionExpirationHours() {
    const parsed = parseFloat(sessionExpiration);
    if (Number.isNaN(parsed) || parsed <= 0) return MAX_SESSION_EXPIRATION_HOURS;
    return Math.min(parsed, MAX_SESSION_EXPIRATION_HOURS);
  }

  // --- Local Storage Helper Functions ---
  const getLocalStorageKey = (type, id) => `chat_${type}_${id}`;

  // Reactive statement to save isHumanAgentActive to local storage
  $: if (persistentSession && !isDemo && typeof localStorage !== 'undefined') {
    try {
      const humanStatusKey = getLocalStorageKey('human_status', sessionId);
      localStorage.setItem(humanStatusKey, JSON.stringify({ isHumanAgentActive }));
    } catch (e) {
      console.error("Error saving human agent status to local storage:", e);
    }
  }

  function loadSessionFromLocalStorage(currentSessionId) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return null;
    try {
      const metaKey = getLocalStorageKey('meta', currentSessionId);
      const messagesKey = getLocalStorageKey('messages', currentSessionId);

      const metaString = localStorage.getItem(metaKey);
      if (!metaString) return null;

      const meta = JSON.parse(metaString);
      if (isSessionExpired(meta.lastActivity)) {
        console.log(`Session ${currentSessionId} expired. Clearing from local storage.`);
        clearSessionFromLocalStorage(currentSessionId);
        return { expired: true };
      }

      const messagesString = localStorage.getItem(messagesKey);
      const humanStatusKey = getLocalStorageKey('human_status', currentSessionId);
      const humanStatusString = localStorage.getItem(humanStatusKey);

      if (!messagesString) return null;

      const loadedMessages = JSON.parse(messagesString);
      const humanStatus = humanStatusString ? JSON.parse(humanStatusString) : { isHumanAgentActive: false };

      console.log(`Loading session ${currentSessionId} from local storage.`);
      return { messages: loadedMessages, ...humanStatus };
    } catch (e) {
      console.error("Error loading session from local storage:", e);
      clearSessionFromLocalStorage(currentSessionId); // Clear potentially corrupted data
      return null;
    }
  }

  function saveSessionToLocalStorage(currentSessionId, currentMessages) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return;
    try {
      const metaKey = getLocalStorageKey('meta', currentSessionId);
      const messagesKey = getLocalStorageKey('messages', currentSessionId);

      const meta = { lastActivity: Date.now() };
      localStorage.setItem(metaKey, JSON.stringify(meta));
      localStorage.setItem(messagesKey, JSON.stringify(currentMessages));
      // console.log(`Session ${currentSessionId} saved to local storage.`);
    } catch (e) {
      console.error("Error saving session to local storage:", e);
    }
  }

  function clearSessionFromLocalStorage(currentSessionId) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return;
    try {
      const metaKey = getLocalStorageKey('meta', currentSessionId);
      const messagesKey = getLocalStorageKey('messages', currentSessionId);
      const humanStatusKey = getLocalStorageKey('human_status', currentSessionId);
      localStorage.removeItem(metaKey);
      localStorage.removeItem(messagesKey);
      localStorage.removeItem(humanStatusKey);
      localStorage.removeItem(getLocalStorageKey('gate', currentSessionId));
      console.log(`Session ${currentSessionId} cleared from local storage.`);
    } catch (e) {
      console.error("Error clearing session from local storage:", e);
    }
  }

  function persistGateChoice(choice) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return;
    try {
      localStorage.setItem(getLocalStorageKey('gate', sessionId), JSON.stringify(choice));
    } catch (e) {
      console.error("Error saving gate choice to local storage:", e);
    }
  }

  function loadGateChoiceFromLocalStorage(currentSessionId) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return null;
    try {
      const stored = localStorage.getItem(getLocalStorageKey('gate', currentSessionId));
      return stored ? normalizeGateChoice(JSON.parse(stored)) : null;
    } catch (e) {
      console.error("Error reading gate choice from local storage:", e);
      return null;
    }
  }

  function getSessionLastActivityFromLocalStorage(currentSessionId) {
    if (typeof localStorage === 'undefined' || !persistentSession || isDemo) return null;
    try {
      const metaKey = getLocalStorageKey('meta', currentSessionId);
      const metaString = localStorage.getItem(metaKey);
      if (!metaString) return null;
      const meta = JSON.parse(metaString);
      return meta?.lastActivity ?? null;
    } catch (e) {
      console.error("Error reading session meta from local storage:", e);
      return null;
    }
  }

  function isSessionExpired(lastActivity) {
    if (!lastActivity) return false;
    const expirationHours = getEffectiveSessionExpirationHours();
    const sessionAgeHours = (Date.now() - lastActivity) / (1000 * 60 * 60);
    return sessionAgeHours > expirationHours;
  }

  function getSessionIdFromCookie() {
    const cookieName = `aisa_agent_${agentId}`;
    const match = document.cookie.match(new RegExp('(^| )' + cookieName + '=([^;]+)'));
    return match ? match[2] : null;
  }

  function getSessionActivityCookieName(sessionIdValue) {
    return `aisa_agent_${agentId}_${sessionIdValue}_last_activity`;
  }

  function getSessionActivityFromCookie(sessionIdValue = sessionId) {
    if (typeof document === 'undefined') return null;
    if (!sessionIdValue) return null;
    const cookieName = getSessionActivityCookieName(sessionIdValue);
    const match = document.cookie.match(new RegExp('(^| )' + cookieName + '=([^;]+)'));
    if (!match) return null;
    const parsed = parseInt(match[2], 10);
    return Number.isNaN(parsed) ? null : parsed;
  }

  function getSessionLastActivity(sessionIdValue = sessionId) {
    if (persistentSession) {
      return getSessionLastActivityFromLocalStorage(sessionIdValue);
    }
    return getSessionActivityFromCookie(sessionIdValue);
  }

  function saveSessionIdToCookie(sessionIdValue) {
    let cookieString = `aisa_agent_${agentId}=${sessionIdValue};path=/;SameSite=Lax`;
    if (persistentSession && !isDemo) {
      const maxAgeSeconds = 30 * 24 * 60 * 60; // 30 days
      cookieString += `;Max-Age=${maxAgeSeconds}`;
    }
    document.cookie = cookieString;
  }

  function saveSessionActivityToCookie(timestamp, sessionIdValue = sessionId) {
    if (typeof document === 'undefined' || isDemo) return;
    if (!sessionIdValue) return;
    const cookieName = getSessionActivityCookieName(sessionIdValue);
    const expirationHours = getEffectiveSessionExpirationHours();
    const maxAgeSeconds = Math.ceil(expirationHours * 60 * 60);
    let cookieString = `${cookieName}=${timestamp};path=/;SameSite=Lax`;
    if (Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0) {
      cookieString += `;Max-Age=${maxAgeSeconds}`;
    }
    document.cookie = cookieString;
  }

  function clearSessionActivityCookie(sessionIdValue) {
    if (typeof document === 'undefined' || isDemo) return;
    if (!sessionIdValue) return;
    const cookieName = getSessionActivityCookieName(sessionIdValue);
    document.cookie = `${cookieName}=;path=/;SameSite=Lax;Max-Age=0`;
  }

  function persistSessionState(currentMessages) {
    if (isDemo) return;
    if (persistentSession) {
      saveSessionToLocalStorage(sessionId, currentMessages);
    } else {
      saveSessionActivityToCookie(Date.now());
    }
  }

  function resetSessionOnBackend(sessionIdToReset) {
    if (isDemo) return;
    if (!apiUrl) {
      console.error("API URL is not defined. Session reset cannot be sent.");
      return;
    }
    fetch(`${apiUrl}/reset-session?sessionId=${sessionIdToReset}`, {
      method: 'DELETE',
      headers: { 'X-Agent-ID': agentId }
    })
      .then(async (response) => {
        if (!response.ok) {
          console.error('Reset chat failed on backend:', await response.text());
        } else {
          console.log(`Session ${sessionIdToReset} reset successfully on backend.`);
        }
      })
      .catch((err) => {
        console.error('Error sending reset chat request:', err);
      });
  }

  async function toggleChat() {
    if (!closable && $chatState.isChatVisible) {
        return;
    }
    chatState.update(s => ({ ...s, isChatVisible: !s.isChatVisible }));
    if ($chatState.isChatVisible) {
      chatState.update(s => ({ ...s, showChatButton: false }));
      await tick();
      if (!isDemo && !wsConnected) {
        initWebSocket();
      }
      await tick();
      setTimeout(() => {
        chatInputComponent?.focusInput();
      }, 0);
    } else if (!isDemo) {
      if (socket) {
        socket.disconnect();
        wsConnected = false;
      }
    }
  }

  async function focusInputSoon() {
    await tick();
    setTimeout(() => {
      chatInputComponent?.focusInput();
    }, 0);
  }

  async function ensureChatVisible() {
    if (!$chatState.isChatVisible) {
      await toggleChat();
    } else {
      chatState.update(s => ({ ...s, showChatButton: false }));
      if (!isDemo && !wsConnected) {
        initWebSocket();
      }
      await focusInputSoon();
    }
  }

  async function initWebSocket() {
    if (isDemo) return;
    const lastActivity = getSessionLastActivity();
    if (isSessionExpired(lastActivity)) {
      await resetChat();
      return;
    }
    if (!apiUrl) {
        console.error("API URL is not defined. WebSocket connection cannot be established.");
        addMessageToUI($_('status.configErrorApi'), 'assistant', { persist: false });
        return;
    }

    socket = io(apiUrl + '/ws-chat', {
      path: '/ws',
      query: {
        sessionId: sessionId,
        agentId: agentId
      },
      transports: ['websocket'],
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 16000
    });

    socket.on('connect', () => {
      console.log('Socket.IO connected');
      wsConnected = true;
      chatState.update(s => ({ ...s, loadingState: null }));

      const contextToSend = getContextToSend();
      if (contextToSend) {
        socket.emit('context', contextToSend);
      }

      if (identity) {
        socket.emit('identity', identity);
      }

      trySendPendingQuestion();
    });

    socket.on('thinking', (data) => {
      chatState.update(s => ({ ...s, loadingState: { type: 'thinking', message: $_('status.thinking') } }));
    });

    socket.on('searching', (data) => {
      chatState.update(s => ({ ...s, loadingState: { type: 'searching', message: $_('status.searching') } }));
    });

    socket.on('take_over', (data) => {
      if (data.status === true) {
        isHumanAgentActive = true;
        addMessageToUI($_('status.humanAgentJoined'), 'system');
      } else {
        isHumanAgentActive = false;
        addMessageToUI($_('status.humanAgentLeft'), 'system');
        if (socket) {
          socket.disconnect();
        }
        initWebSocket();
        addMessageToUI($_('status.assistantBack'), 'system');
      }
    });

    socket.on('token', async (data) => {
      try {
        const sender = isHumanAgentActive ? 'human_agent' : 'assistant';
        const content = data.content;
        chatState.update(s => ({ ...s, loadingState: { type: 'writing' } }));
        const isNewStream = !isStreamingMessage || streamingSender !== sender;

        if (isNewStream) {
          messagesComponent?.prepareForStreaming();
          isStreamingMessage = true;
          streamingSender = sender;
          currentAssistantMessage = content;
          addMessageToUI(currentAssistantMessage, sender); // This already persists session state
        } else {
          currentAssistantMessage += content;
          const last = $chatState.messages.at(-1);
          if (last && last.sender === sender) {
            last.content = marked.parse(currentAssistantMessage.replace(/\【.*?】/g,''));
            last.links = extractLinks(currentAssistantMessage);
            chatState.update(s => ({ ...s, messages: [...$chatState.messages] }));
            // Persist after updating streamed message
            persistSessionState($chatState.messages);
          } else {
            addMessageToUI(currentAssistantMessage, sender); // Fallback to ensure message is visible
          }
        }
        await tick();
        if (messagesComponent?.element) messagesComponent.element.scrollTop = messagesComponent.element.scrollHeight;
      } catch (err) {
        console.error('Error processing token:', err);
      }
    });

    socket.on('products_search', async () => {
      try {
        const products = await fetchProducts();
        if (products && products.length > 0) {
          const lastMessage = $chatState.messages[$chatState.messages.length - 1];
          if (lastMessage && lastMessage.sender === 'assistant') {
            $chatState.messages[$chatState.messages.length - 1] = { ...lastMessage, products: products };
            chatState.update(s => ({ ...s, messages: [...$chatState.messages] }));
            // Persist after adding carousel
            persistSessionState($chatState.messages);
          }
        }
      } catch (err) {
        console.error('Error processing products_search:', err);
      }
    });

    socket.on('done', () => {
      chatState.update(s => ({ ...s, loadingState: null }));
      if (isStreamingMessage) {
        const received = $chatState.messages.at(-1);
        dispatchMessageEvent('autocust:messageReceived', {
          sender: streamingSender,
          messageId: received?.sender === streamingSender ? received.id : null,
          text: currentAssistantMessage.replace(/\【.*?】/g, ''),
          ctaUrls: received?.sender === streamingSender ? (received.links || []).map(l => l.url) : [],
        });
      }
      messagesComponent?.cleanupAfterStreaming();
      // Ensure final state of messages is saved
      if ($chatState.messages.length > 0) {
          persistSessionState($chatState.messages);
      }
      currentAssistantMessage = ''; // Reset after potential save
      isStreamingMessage = false;
      streamingSender = null;
      flushPendingSuggestion();
    });

    socket.on('error', (content) => {
      chatState.update(s => ({ ...s, loadingState: null }));
      console.error('Socket.IO error:', content);
      addMessageToUI($_('status.error'), 'assistant'); // This will save
      isStreamingMessage = false;
      streamingSender = null;
      flushPendingSuggestion();
    });

    socket.on('disconnect', (reason) => {
      console.log('Socket.IO disconnected:', reason);
      wsConnected = false;
      if ($chatState.isChatVisible && reason !== 'io client disconnect') {
        chatState.update(s => ({ ...s, loadingState: { type: 'reconnecting', message: $_('status.reconnecting') } }));
      }
    });

    socket.on('reconnect_attempt', (attempt) => {
      console.log(`Attempting reconnect ${attempt}/${socket.io.opts.reconnectionAttempts}`);
    });

    socket.on('reconnect_failed', () => {
      console.log('Max reconnect attempts reached.');
      chatState.update(s => ({ ...s, loadingState: null }));
      addMessageToUI($_('status.reconnectFailed'), 'assistant', { persist: false });
    });
  }




  // One CTA button per destination: a link repeated in the same message (often
  // with different anchor texts) must not produce duplicate buttons.
  function dedupeLinksByUrl(links) {
    const seenUrls = new Set();
    return (links || []).filter(link => {
      if (!link || seenUrls.has(link.url)) return false;
      seenUrls.add(link.url);
      return true;
    });
  }

  function extractLinks(markdownText) {
    if (!markdownText) return [];
    const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
    const links = [];
    let match;
    while ((match = linkRegex.exec(markdownText)) !== null) {
      links.push({ text: match[1], url: match[2] });
    }
    return dedupeLinksByUrl(links);
  }

  function toDateInstance(value) {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }
    if (value === null || value === undefined || value === '') {
      return null;
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function toIsoString(date) {
    return date.toISOString();
  }

  function areDatesOnSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  async function fetchProducts() {
    if (isDemo) return demoProducts;
    try {
      const response = await fetch(`${apiUrl}/products/${sessionId}`, { headers: { 'X-Agent-ID': agentId } });
      if (!response.ok) {
          console.error(`Error fetching products: ${response.status} ${response.statusText}`);
          return null;
      }
      return (await response.json()).products;
    } catch (error) {
      console.error('Error fetching products:', error);
      return null;
    }
  }

  function addMessageToUI(content, sender, additionalData = {}) {
    let processedContent;
    let links = [];
    const shouldPersistMessage = additionalData.hasOwnProperty('persist') ? additionalData.persist : true;
    const rawMarkdown = content || '';

    const lastMessage = $chatState.messages.filter(m => m.type !== 'date').pop();
    const now = new Date();
    // The first message of a transcript is always the canned initial greeting
    // (seeded before the socket connects). Its links stay inline in the bubble:
    // no CTA buttons below it.
    const isInitialMessage = !lastMessage;

    if (sender === 'assistant' || sender === 'human_agent') {
      links = isInitialMessage ? [] : extractLinks(rawMarkdown);
      const cleanedMarkdown = rawMarkdown.replace(/\【.*?】/g, '');
      processedContent = marked.parse(cleanedMarkdown);
    } else if (sender === 'user') { // This will apply to 'user'
      processedContent = marked.parse(rawMarkdown);
    } else if (sender === 'system') {
        processedContent = rawMarkdown;
    }

    if (!lastMessage || new Date(lastMessage.date).toDateString() !== now.toDateString()) {
        chatState.update(s => ({ ...s, messages: [...s.messages, { type: 'date', date: now }] }));
    }

    chatState.update(s => ({
      ...s,
      messages: [
        ...s.messages,
        {
          content: processedContent, // Now always HTML
          sender,
          links,
          products: additionalData.products || [],
          url: additionalData.url || '',
          ctaText: additionalData.ctaText || displayCtaText,
          ...(additionalData.kind ? { kind: additionalData.kind } : {}),
          ...(additionalData.suggestion ? { suggestion: additionalData.suggestion } : {}),
          id: additionalData.id || generateUUID(),
          date: new Date()
        }
      ]
    }));

    if (shouldPersistMessage) {
      persistSessionState($chatState.messages);
    }

    tick().then(() => {
      if (messagesComponent?.element && !isDemo) {
        messagesComponent.element.scrollTop = messagesComponent.element.scrollHeight;
      }
    });
  }

  function processMessagesAndAddSeparators(messageList) {
    if (!messageList || messageList.length === 0) {
        return [];
    }
    const processed = [];
    let lastDateString = null;
    let isInitialMessage = true;
    messageList.forEach(msg => {
        if (msg.type === 'date') return; // Skip old separators

        const msgDate = new Date(msg.date);
        const msgDateString = msgDate.toDateString();

        if (msgDateString !== lastDateString) {
            processed.push({ type: 'date', date: msgDate });
            lastDateString = msgDateString;
        }
        // Same rule as addMessageToUI: the initial greeting never carries CTA
        // buttons, including in sessions persisted before this rule existed.
        processed.push(isInitialMessage ? { ...msg, links: [] } : { ...msg, links: dedupeLinksByUrl(msg.links) });
        isInitialMessage = false;
    });
    return processed;
  }

  function formatPrice(price) {
     try {
        const locale = navigator.language || 'en';
        return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(price);
     } catch (e) {
        console.warn("Intl.NumberFormat failed, falling back to basic format.", e);
        return `€${Number(price).toFixed(2)}`;
     }
  }

  function calculateDiscount(price, regularPrice) {
    if (!regularPrice || regularPrice <= price) return null;
    const discount = ((regularPrice - price) / regularPrice) * 100;
    return `-${Math.round(discount)}%`;
  }

  function trySendPendingQuestion() {
    if (!pendingAutoSendMessage) return;
    if (isDemo || !wsConnected || $chatState.loadingState) return;
    pendingAutoSendMessage = null;
    sendMessage();
  }

  export async function openChat() {
    await ensureChatVisible();
    // Emit event for GTM/attribution tracking
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('autocust:chatOpened', { detail: {} }));
    }
  }

  export function closeChat() {
    if (!closable) return;
    if ($chatState.isChatVisible) {
      toggleChat();
    }
  }

  export async function askQuestion(question, { sendImmediately = false, focusInput = true } = {}) {
    const prepared = (question ?? '').toString().trim();
    if (!prepared) return;

    await ensureChatVisible();
    chatState.update(s => ({ ...s, userInput: prepared }));

    if (focusInput) {
      await focusInputSoon();
    }

    if (sendImmediately) {
      pendingAutoSendMessage = prepared;
      trySendPendingQuestion();
    }
  }

  function handleExternalAsk(event) {
    const detail = event?.detail || {};
    const { question, message, sendImmediately = false, focusInput = true } = detail;
    const payload = question ?? message;
    if (!payload) return;
    askQuestion(payload, { sendImmediately, focusInput });
  }

  // The API replaces the whole context on every `context` event: send the widget
  // context merged with the gate choice, or the plain context when there is no choice.
  // The latest suggest() proposal is merged too, so the LLM knows what the user answers to.
  function getContextToSend() {
    const base = gate && gateChoice ? mergeGateContext(context, gateChoice) : context;
    const suggestion = [...$chatState.messages].reverse().find(m => m.kind === 'suggestion' && m.suggestion);
    return suggestion ? mergeSuggestionContext(base, suggestion) : base;
  }

  function emitContext() {
    if (!socket || !wsConnected) return;
    const contextToSend = getContextToSend();
    if (contextToSend) {
      socket.emit('context', contextToSend);
    }
  }

  // --- Public API for the host page (exposed by embed.js on window.autocustChatWidget) ---

  // Metadata only by default: the text goes in only with data-emit-message-text="true",
  // because any script on the host page can listen to window events.
  function dispatchMessageEvent(name, { text, ...meta }) {
    if (typeof window === 'undefined' || isDemo) return;
    const detail = {
      sessionId,
      ...meta,
      length: text.length,
      timestamp: new Date().toISOString(),
    };
    if (emitMessageText === true) detail.text = text;
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }

  // Replaces the whole widget context (same as data-context) and sends it now.
  // Reassigning `context` makes reconnects send the new value too.
  export function updateContext(newContext) {
    context = newContext ?? null;
    emitContext();
  }

  // A suggestion added while a reply streams would be overwritten by the next
  // tokens (they update the last assistant message): hold it until 'done'.
  let pendingSuggestion = null;

  function flushPendingSuggestion() {
    if (!pendingSuggestion) return;
    const queued = pendingSuggestion;
    pendingSuggestion = null;
    addSuggestionMessage(queued);
  }

  function addSuggestionMessage({ id, suggestion }) {
    addMessageToUI(suggestion.text, 'assistant', {
      kind: 'suggestion',
      id,
      url: suggestion.ctaUrl || '',
      ...(suggestion.ctaText ? { ctaText: suggestion.ctaText } : {}),
      suggestion: { id, text: suggestion.text, options: suggestion.options, chosen: null },
    });
    emitContext();
  }

  // Shows a proposal from the host page as an assistant bubble, without calling the LLM.
  // Returns the suggestion id, or null when the input is invalid or the gate is pending.
  export function showSuggestion(raw) {
    const suggestion = normalizeSuggestion(raw);
    if (!suggestion) {
      console.warn('autocustChatWidget.suggest: invalid suggestion', raw);
      return null;
    }
    if (gatePending) {
      console.warn('autocustChatWidget.suggest: ignored while the gate question is unanswered');
      return null;
    }
    const entry = { id: generateUUID(), suggestion };
    if ($chatState.loadingState || isStreamingMessage) {
      pendingSuggestion = entry;
    } else {
      addSuggestionMessage(entry);
    }
    return entry.id;
  }

  function dispatchSuggestionClicked(message, detail) {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('autocust:suggestionClicked', {
      detail: {
        sessionId,
        suggestionId: message.suggestion.id,
        ...detail,
        timestamp: new Date().toISOString(),
      },
    }));
  }

  function selectSuggestionOption({ message, option }) {
    if (message.suggestion.chosen) return;
    if (isDemo || !wsConnected || $chatState.loadingState) return;

    dispatchSuggestionClicked(message, { action: 'option', optionId: option.id, label: option.label });

    // Mark as answered (hides the buttons, also after a reload) and tell the LLM the choice
    chatState.update(s => ({
      ...s,
      messages: s.messages.map(m => m.id === message.id
        ? { ...m, suggestion: { ...m.suggestion, chosen: option.label } }
        : m),
    }));
    persistSessionState($chatState.messages);
    emitContext();

    // Sent as a normal user message, so the LLM answers it
    chatState.update(s => ({ ...s, userInput: option.label }));
    sendMessage();
  }

  function handleSuggestionCta({ message }) {
    dispatchSuggestionClicked(message, { action: 'cta', url: message.url });
  }

  // Keeps the question bubble in sync with the config: added right after the greeting
  // while the gate is pending, dropped when the feature has been turned off.
  function syncGateQuestionBubble() {
    const messages = $chatState.messages;
    const hasUserMessage = messages.some(m => m.sender === 'user');
    const hasQuestion = messages.some(m => m.kind === 'gate_question');
    if (gate && !gateChoice && !hasUserMessage) {
      if (!hasQuestion && messages.some(m => m.sender === 'assistant')) {
        addMessageToUI(gate.question, 'assistant', { kind: 'gate_question' });
      }
    } else if (!gate && hasQuestion && !hasUserMessage) {
      chatState.update(s => ({ ...s, messages: s.messages.filter(m => m.kind !== 'gate_question') }));
      persistSessionState($chatState.messages);
    }
  }

  function selectGateOption(option) {
    if (!gatePending) return;
    const choice = { id: option.id, label: option.label, reply: option.reply, question: gate.question };
    if (option.context) choice.context = option.context;
    gateChoice = choice;
    persistGateChoice(choice);

    // Local only: the choice is never sent as a chat message, so the LLM is not called
    addMessageToUI(option.label, 'user');
    addMessageToUI(option.reply, 'assistant');
    emitContext();

    if (isDemo) {
      appendDemoConversation();
    } else if (!isMobileDevice()) {
      tick().then(() => chatInputComponent?.focusInput());
    }
  }

  async function sendMessage() {
    if (isDemo || gatePending) return;
    const message = $chatState.userInput.trim();
    if (!message || $chatState.loadingState) return;

    const lastActivity = getSessionLastActivity();
    if (isSessionExpired(lastActivity)) {
      pendingAutoSendMessage = message;
      chatState.update(s => ({ ...s, userInput: '' }));
      await resetChat();
      trySendPendingQuestion();
      return;
    }

    if (!wsConnected) return;

    pendingAutoSendMessage = null;

    addMessageToUI(message, 'user'); // This will save if persistentSession is true
    chatState.update(s => ({ ...s, userInput: '' }));
    chatState.update(s => ({ ...s, loadingState: { type: 'waiting' } }));
    currentAssistantMessage = ''; // Reset for the new bot message stream
    isStreamingMessage = false;
    streamingSender = null;

    try {
      socket.emit('message', { chatInput: message });
      const sent = $chatState.messages.at(-1);
      dispatchMessageEvent('autocust:messageSent', {
        sender: 'user',
        messageId: sent?.id ?? null,
        text: message,
        ctaUrls: [],
      });
    } catch (err) {
      console.error("Error sending message:", err);
      addMessageToUI($_('status.sendError'), 'assistant'); // This will save
      chatState.update(s => ({ ...s, loadingState: null }));
    }
    chatInputComponent?.focusInput();
  }

  function sendQuickMessage(message) {
    if (isDemo || !!$chatState.loadingState) return;
    chatState.update(s => ({ ...s, userInput: message }));
    sendMessage();
  }

  function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      var r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  function setupDemoMessages() {
      gateChoice = null;
      chatState.update(s => ({ ...s, messages: [] }));
      addMessageToUI(initialMessage ?? demoInitialMessage, 'assistant');
      if (gate) {
          // The rest of the demo conversation follows once an option is picked
          syncGateQuestionBubble();
          return;
      }
      appendDemoConversation();
  }

  function appendDemoConversation() {
      addMessageToUI(demoUserMessage, 'user');
      addMessageToUI(demoAssistantReplyText, 'assistant', {
          url: demoCta.url,
          ctaText: demoCta.text,
          products: demoProducts
      });
      addMessageToUI($_('status.humanAgentJoined'), 'system');
      addMessageToUI(demoHumanAgentReply, 'human_agent');
      tick().then(() => {
        if (messagesComponent?.element) {

        }
      });
  }

  async function resetChat() {
    if (isDemo) {
        setupDemoMessages();
        return;
    }

    const oldSessionId = sessionId; // Store the old ID for cleanup

    if (persistentSession && !isDemo) {
      clearSessionFromLocalStorage(oldSessionId);
    }
    if (!persistentSession && !isDemo) {
      clearSessionActivityCookie(oldSessionId);
    }

    // Generate a new session ID and save it
    sessionId = generateUUID();
    saveSessionIdToCookie(sessionId);

    gateChoice = null;
    chatState.update(s => ({ ...s, messages: [] }));
    currentAssistantMessage = '';
    chatState.update(s => ({ ...s, loadingState: null }));
    // Add initial message to the new session (this will save it to local storage with the new ID)
    addMessageToUI(displayInitialMessage, 'assistant');
    syncGateQuestionBubble();

    if (socket) {
      socket.disconnect();
      wsConnected = false;
    }

    // Tell the backend to reset/clean up the OLD session
    resetSessionOnBackend(oldSessionId);

    // If the chat is visible, start a new WebSocket connection with the new session ID
    if ($chatState.isChatVisible) {
      initWebSocket();
    }
  }

  function isMobileDevice() {
    if (typeof navigator === 'undefined') return false;
    const userAgent = navigator.userAgent || navigator.vendor || window.opera;
    // Basic check for common mobile OS and devices
    if (/android/i.test(userAgent)) {
      return true;
    }
    if (/iPad|iPhone|iPod/.test(userAgent) && !window.MSStream) {
      return true;
    }
    // Check for common mobile screen sizes (less reliable but can be a fallback)
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
    return false;
  }

  onMount(() => {
    updateViewportHeight();
    applyCustomStyles(customCSS);

    const externalAskListener = (event) => handleExternalAsk(event);
    if (typeof window !== 'undefined') {
      window.addEventListener('autocust:ask', externalAskListener);
    }

    chatState.update(s => ({ ...s, isChatVisible: startOpen, showChatButton: !startOpen }));

    const visualViewport = typeof window !== 'undefined' ? window.visualViewport : null;
    if (visualViewport) {
      visualViewport.addEventListener('resize', syncVisualViewport);
      visualViewport.addEventListener('scroll', syncVisualViewport);
    }

    if (isDemo) {
        setupDemoMessages();
    } else {
        let loadedMessagesFromStorage = false;

        if (persistentSession) {
            const storedSession = loadSessionFromLocalStorage(sessionId);
            if (storedSession?.expired) {
                const oldSessionId = sessionId;
                sessionId = generateUUID();
                resetSessionOnBackend(oldSessionId);
            } else if (storedSession) {
                if (storedSession.messages) {
                    chatState.update(s => ({ ...s, messages: processMessagesAndAddSeparators(storedSession.messages) }));
                    loadedMessagesFromStorage = true;
                }
                if (storedSession.hasOwnProperty('isHumanAgentActive')) {
                    isHumanAgentActive = storedSession.isHumanAgentActive;
                }
                // Update last activity timestamp as session is now active
                persistSessionState($chatState.messages);
            } else {
                // Session not found
            }
        } else {
            const lastActivity = getSessionActivityFromCookie();
            if (isSessionExpired(lastActivity)) {
                const oldSessionId = sessionId;
                sessionId = generateUUID();
                clearSessionActivityCookie(oldSessionId);
                resetSessionOnBackend(oldSessionId);
            }
        }

        saveSessionIdToCookie(sessionId); // Save/update cookie, respecting persistentSession for Max-Age

        gateChoice = loadGateChoiceFromLocalStorage(sessionId);

        if (!loadedMessagesFromStorage && $chatState.messages.length === 0) {
            addMessageToUI(displayInitialMessage, 'assistant'); // This will also save if persistentSession is true
        }
        syncGateQuestionBubble();

        if (startOpen) {
            if (!wsConnected) {
                initWebSocket();
            }
        }

        // Set fullScreen to true if on mobile and not explicitly set to false
        if (!fullScreen && isMobileDevice()) {
            fullScreen = true;
            updateViewportHeight();
        }
    }

    return () => {
      if (!isDemo) {
          if (socket) {
              socket.disconnect();
              wsConnected = false;
          }
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('autocust:ask', externalAskListener);
      }
      if (visualViewport) {
        visualViewport.removeEventListener('resize', syncVisualViewport);
        visualViewport.removeEventListener('scroll', syncVisualViewport);
      }
      removeCustomStyles();
    };
  });

  afterUpdate(() => {
    applyCustomStyles(customCSS);
  });

  function renderAddToCartButton(product) {
    const buttonText = $_('product.buyButton');
    if (isDemo || !cms) {
      return `<a href="${addUtmParams(product.url, 'chat', 'chatbot', 'chatbot_add_to_cart', enableUTM)}" target="_blank" class="add-to-cart"><span>${buttonText}</span></a>`;
    }
    if (cms === 'prestashop') {
      return `
        <form class="product-miniature__form" action="/carrello" method="post">
          <input type="hidden" name="id_product" value="${product.id}">
          <input type="hidden" name="id_product_attribute" value="${product.id_product_attribute || 0}">
          <input type="hidden" name="qty" value="1" class="form-control input-qty">
          <input type="hidden" name="token" value="${window.prestashop?.static_token || ''}">
          <input type="hidden" name="add" value="1">
          <button class="btn add-to-cart" data-button-action="add-to-cart" type="submit"><span>${buttonText}</span></button>
        </form>`;
    }
    return `<a href="${addUtmParams(product.url, 'chat', 'chatbot', 'chatbot_add_to_cart', enableUTM)}" target="${openInNewTab ? '_blank' : '_self'}" class="add-to-cart"><span>${buttonText}</span></a>`;
  }


</script>

<div
  id="chat-widget"
  bind:this={widgetElement}
  class="{position} theme-{theme}"
  class:fullscreen="{$chatState.isChatVisible && fullScreen}"
  style:--widget-font-size={fontSize}
  style:--widget-mobile-font-size={mobileFontSize}
  style:--widget-width={width}
  style:--widget-height={height}
  style:--user-msg-bg={userMessageBgColor}
  style:--user-msg-text={userMessageTextColor}
  style:--assistant-msg-bg={assistantMessageBgColor}
  style:--assistant-msg-text={assistantMessageTextColor}
  style:--human-agent-msg-bg={humanAgentMessageBgColor}
  style:--human-agent-msg-text={humanAgentMessageTextColor}
  style:--chat-btn-bg={chatButtonBgColor}
  style:--chat-btn-text={chatButtonTextColor}
  style:--cta-btn-bg={ctaButtonBgColor}
  style:--cta-btn-text={ctaButtonTextColor}
  style:--cta-btn-hover-bg={ctaButtonHoverBgColor}
  style:--cta-btn-hover-text={ctaButtonHoverTextColor}
  style:--header-bg={headerBgColor}
  style:--header-text={headerTextColor}
  style:--widget-z-index={zIndex}
>
  {#if $chatState.showChatButton || isDemo}
    <ChatButton
      isChatVisible={$chatState.isChatVisible}
      on:toggleChat={toggleChat}
    />
  {/if}

  {#if $chatState.isChatVisible}
    <div id="chat-container" transition:grow={{ duration: 300, origin: transitionOrigin }} on:outroend={() => chatState.update(s => ({ ...s, showChatButton: true }))}>
      <ChatHeader
        on:resetChat={resetChat}
        on:toggleChat={toggleChat}
      />
      <Messages
        bind:this={messagesComponent}
        gateOptions={gatePending ? gate.options : null}
        on:select={(e) => selectGateOption(e.detail)}
        on:suggestionSelect={(e) => selectSuggestionOption(e.detail)}
        on:suggestionCta={(e) => handleSuggestionCta(e.detail)}
      />

      {#if predefinedQuestions && predefinedQuestions.length > 0 && !gatePending}
        <QuickReplies
          on:sendQuickMessage={(e) => sendQuickMessage(e.detail)}
        />
      {/if}

      <ChatInput
        bind:this={chatInputComponent}
        locked={gatePending}
        on:sendMessage={sendMessage}
      />
      <ChatFooter />
    </div>
  {/if}
</div>

<style scoped>
:host {
  font-family: system-ui, Arial, sans-serif;
  color: var(--primary-text-color, #222);
  background: none;
  line-height: 1.5; /* Base line-height for the widget */
  -webkit-text-size-adjust: 100%; /* Prevent iOS auto-zoom when focusing inputs */
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

/* Reset and establish baseline for widget elements */
#chat-widget,
#chat-widget * {
  font-family: inherit; /* Inherit from :host */
  font-size: inherit;   /* Inherit from :host, allow specific overrides */
  line-height: inherit; /* Inherit from :host or parent, allow specific overrides */
  font-weight: normal;
  font-style: normal;
  text-transform: none; /* Prevent unwanted global text transformations */
  letter-spacing: normal;
  text-shadow: none;
  box-sizing: border-box; /* Consistent box model */
}

.theme-light {
  --container-bg: #e0e0e0;
  --header-bg: #e8e8e8;
  --header-text: #000000;
  --messages-bg: #ffffff;
  --input-area-bg: #e8e8e8;
  --input-bg: #ffffff;
  --input-text: #000000;
  --disclaimer-text: #656565;
  --primary-text-color: #000000;
  --link-color: var(--primary-text-color);
  --cta-hover-bg: #000000;
  --cta-hover-text: #ffffff;
  --product-card-bg: #ffffff;
  --product-card-shadow: rgba(0, 0, 0, 0.1);
  --product-border-color: #f8f8f8;
  --add-to-cart-border-color: #000000;
  --add-to-cart-hover-bg: rgba(0, 0, 0, 0.05);
  --loading-bg: #f8f8f8;
  --loading-text-color: #666;
  --loading-dot-color: #666;
  --disabled-input-bg: #eeeeee;
  --disabled-button-bg: #cccccc;
}

.theme-dark {
  --container-bg: #2a2a2a;
  --header-bg: #1e1e1e;
  --header-text: #ffffff;
  --messages-bg: #333333;
  --input-area-bg: #1e1e1e;
  --input-bg: #4a4a4a;
  --input-text: #ffffff;
  --disclaimer-text: #aaaaaa;
  --primary-text-color: #ffffff;
  --link-color: var(--primary-text-color);
  --cta-hover-bg: #ffffff;
  --cta-hover-text: #000000;
  --product-card-bg: #3a3a3a;
  --product-card-shadow: rgba(255, 255, 255, 0.1);
  --product-border-color: #444444;
  --add-to-cart-border-color: #ffffff;
  --add-to-cart-hover-bg: rgba(255, 255, 255, 0.1);
  --loading-bg: #4a4a4a;
  --loading-text-color: #cccccc;
  --loading-dot-color: #cccccc;
  --disabled-input-bg: #555555;
  --disabled-button-bg: #777777;
}


#chat-widget {
  position: fixed;
  z-index: var(--widget-z-index);
  font-family: Arial, sans-serif;
  display: flex;
  gap: 10px;
  font-size: var(--widget-font-size, 16px);
  -webkit-text-size-adjust: 100%;
  --chat-viewport-height: 100dvh;
}

/* Default positioning classes */
.top-left { top: 20px; left: 20px; flex-direction: column; align-items: flex-start; }
.top-right { top: 20px; right: 20px; flex-direction: column; align-items: flex-end; }
.bottom-left { bottom: 20px; left: 20px; flex-direction: column-reverse; align-items: flex-start; }
.bottom-right { bottom: 20px; right: 20px; flex-direction: column-reverse; align-items: flex-end; }

/* Fullscreen styles */
#chat-widget.fullscreen {
  top: var(--chat-viewport-offset-top, 0px); left: 0; right: 0;
  width: 100%;
  height: var(--chat-viewport-height, 100dvh);
  max-height: var(--chat-viewport-height, 100dvh);
  z-index: 2147483647;
}
#chat-widget.fullscreen #chat-container {
  width: 100%; height: 100%;
  border-radius: 0; box-shadow: none;
}

#chat-container {
  width: var(--widget-width);
  height: var(--widget-height);
  background-color: var(--container-bg);
  border-radius: 10px; box-shadow: 0 0 10px rgba(0, 0, 0, 0.1);
  overflow: hidden; display: flex; flex-direction: column;
}

/* Keep the header reachable in short windows (20px offset on each side) */
#chat-widget:not(.fullscreen) #chat-container {
  max-height: calc(100dvh - 40px);
}

@media (max-width: 480px) {
  #chat-widget:not(.fullscreen) {
    font-size: var(--widget-mobile-font-size, 12px);
  }
  #chat-widget:not(.fullscreen) #chat-container {
    width: 90vw; height: calc(90vh - 20px);
  }
}

:global(.product-carousel) { display: flex; overflow-x: auto; padding: 10px 0; margin-top: 10px; }
:global(.carousel-product) {
  flex: 0 0 auto;
  width: 150px;
  margin-right: 10px;
  background-color: var(--product-card-bg);
  border: 1px solid var(--product-border-color);
  border-radius: 5px;
  padding: 10px;
  text-align: center;
  color: inherit;
  display: block;
  transition: transform 0.2s, box-shadow 0.2s;
}
:global(.carousel-product:hover) { transform: translateY(-2px); box-shadow: 0 4px 8px var(--product-card-shadow); }
:global(.product-link) { text-decoration: none; color: inherit; display: block; position: relative; }
:global(.discount-label) {
  position: absolute; top: 0; left: -10px; background-color: #666;
  color: white; padding: 6px 10px; font-size: 12px;
}
:global(.product-link img) { width: 100%; height: 100px; object-fit: cover; margin-bottom: 5px; }
:global(.carousel-product h4) { margin: 5px 0; font-size: 14px; color: var(--primary-text-color); }
:global(.product-brand) { font-size: 12px; color: var(--disclaimer-text); margin: 5px 0; }
:global(.product-price) { margin: 5px 0; color: var(--primary-text-color); }
:global(.current-price) { font-weight: bold; font-size: 16px; }
:global(.regular-price) { text-decoration: line-through #8B0000 2px; color: inherit; font-size: 14px; margin-right: 5px; }
:global(.product-miniature__form) { margin-top: 10px; }
:global(.add-to-cart) {
  background-color: var(--cta-btn-bg); color: var(--cta-btn-text);
  border: none; border-radius: 20px; padding: 8px 12px; cursor: pointer;
  display: block;
  transition: background-color 0.3s, color 0.3s; margin: 10px auto 0;
  text-decoration: none; font-size: 14px; text-align: center; width: 100%;
  box-sizing: border-box;
}
:global(.add-to-cart:hover) {
  background-color: var(--cta-btn-hover-bg, var(--cta-hover-bg));
  color: var(--cta-btn-hover-text, var(--cta-hover-text));
}
</style>
