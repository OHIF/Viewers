import React from 'react';
import Heading from '@theme-original/DocCard/Heading';

// Docusaurus takes a leading emoji of a label as the icon of its card, and
// Unicode counts digits as emoji: "3.14 -> 3.15" became the icon "3" and the
// title ".14 -> 3.15". Such a card keeps its whole label and a default icon.
export default function DocCardHeading(props) {
  const { item, icon } = props;
  if (!/^[0-9#*]$/.test(icon)) {
    return <Heading {...props} />;
  }
  return (
    <Heading
      {...props}
      icon={item.type === 'category' ? '🗃️' : '📄️'}
      title={item.label}
    />
  );
}
