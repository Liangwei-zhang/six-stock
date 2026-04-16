import { useLayoutEffect } from 'react';
import { Converter } from 'opencc-js/t2cn';

const toSimplifiedChinese = Converter({ from: 'tw', to: 'cn' });
const CONVERTED_ATTRIBUTES = ['aria-label', 'placeholder', 'title'] as const;
const SKIPPED_TAGS = new Set(['CODE', 'INPUT', 'NOSCRIPT', 'OPTION', 'PRE', 'SCRIPT', 'STYLE', 'TEXTAREA']);
const DOMAIN_TERM_OVERRIDES: Array<readonly [RegExp, string]> = [
  [/(?:訊號|讯号)/g, '信号'],
];

export function convertTraditionalToSimplified(value: string): string {
  if (!value.trim()) {
    return value;
  }

  return DOMAIN_TERM_OVERRIDES.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    toSimplifiedChinese(value),
  );
}

function shouldSkipElement(element: Element | null): boolean {
  if (!element) {
    return false;
  }

  if (element.closest('[data-opencc-ignore="true"]')) {
    return true;
  }

  return SKIPPED_TAGS.has(element.tagName);
}

function convertElementAttributes(element: Element): void {
  if (shouldSkipElement(element)) {
    return;
  }

  for (const attributeName of CONVERTED_ATTRIBUTES) {
    const original = element.getAttribute(attributeName);
    if (!original) {
      continue;
    }

    const converted = convertTraditionalToSimplified(original);
    if (converted !== original) {
      element.setAttribute(attributeName, converted);
    }
  }
}

function convertNode(node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const parentElement = node.parentElement;
    if (shouldSkipElement(parentElement)) {
      return;
    }

    const original = node.textContent ?? '';
    if (!original.trim()) {
      return;
    }

    const converted = convertTraditionalToSimplified(original);
    if (converted !== original) {
      node.textContent = converted;
    }
    return;
  }

  if (!(node instanceof Element) && !(node instanceof Document) && !(node instanceof DocumentFragment)) {
    return;
  }

  if (node instanceof Element) {
    if (shouldSkipElement(node)) {
      return;
    }
    convertElementAttributes(node);
  }

  for (const childNode of Array.from(node.childNodes)) {
    convertNode(childNode);
  }
}

export function useSimplifiedChinese(enabled = true): void {
  useLayoutEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return;
    }

    convertNode(document.body);

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          convertNode(mutation.target);
          continue;
        }

        if (mutation.type === 'attributes' && mutation.target instanceof Element) {
          convertElementAttributes(mutation.target);
          continue;
        }

        for (const addedNode of Array.from(mutation.addedNodes)) {
          convertNode(addedNode);
        }
      }
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...CONVERTED_ATTRIBUTES],
    });

    return () => {
      observer.disconnect();
    };
  }, [enabled]);
}