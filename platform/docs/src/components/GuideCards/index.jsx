import React from 'react';
import styles from './styles.module.css';

const icons = {
  humans: (
    <>
      <circle
        cx="12"
        cy="7.5"
        r="4"
      />
      <path d="M4 21c0-4.5 3.5-7 8-7s8 2.5 8 7" />
    </>
  ),
  agents: (
    <>
      <rect
        x="3"
        y="4"
        width="18"
        height="16"
        rx="2"
      />
      <path d="m7 10 3 2-3 2M13 15h4" />
    </>
  ),
};

export default function GuideCards({ children }) {
  return <div className={styles.guides}>{children}</div>;
}

// Each card ends with an ordinary Markdown link. Docusaurus resolves it
// against the current docs version and the plain Markdown keeps it too.
export function GuideCard({ icon, children }) {
  return (
    <div className={styles.guide}>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {icons[icon]}
      </svg>
      {children}
    </div>
  );
}
