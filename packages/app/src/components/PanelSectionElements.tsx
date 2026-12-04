import * as React from 'react';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';

import styles from '@styles/LogSidePanel.module.scss';

export const CollapsibleSection = ({
  title,
  children,
  initiallyCollapsed,
}: {
  title: string;
  children: React.ReactNode;
  initiallyCollapsed?: boolean;
}) => {
  const [collapsed, setCollapsed] = React.useState(initiallyCollapsed ?? false);

  return (
    <div className="my-3">
      <div
        className="d-flex align-items-center mb-1 text-white-hover w-50"
        role="button"
        onClick={() => setCollapsed(!collapsed)}
      >
        {collapsed ? (
          <IconChevronRight size={14} className="me-2" />
        ) : (
          <IconChevronDown size={14} className="me-2" />
        )}
        <div className="fs-7">{title}</div>
      </div>
      {collapsed ? null : <div className="mb-4">{children}</div>}
    </div>
  );
};

export const SectionWrapper: React.FC<
  React.PropsWithChildren<{ title?: React.ReactNode }>
> = ({ children, title }) => (
  <div className={styles.panelSectionWrapper}>
    {!!title && <div className={styles.panelSectionWrapperTitle}>{title}</div>}
    {children}
  </div>
);
