import React from 'react';
import styles from './styles.module.css';

// The children are ordinary Markdown images, one per paragraph, so the plain
// Markdown export keeps them. Each links to its own file to open at full size.

/**
 * Two pictures of the same step: the first is Before, the second is After. `wide` puts them below
 * each other, each as wide as the text, for diagrams whose labels are too small side by side.
 */
export function BeforeAfter({ children, wide = false }) {
  const wideClass = wide ? ` ${styles.wide}` : '';
  return <div className={`${styles.shots} ${styles.beforeAfter}${wideClass}`}>{children}</div>;
}

/** Pictures side by side, for the steps of a flow or a set of examples. */
export default function Screenshots({ children }) {
  return <div className={styles.shots}>{children}</div>;
}
