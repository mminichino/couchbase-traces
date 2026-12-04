import { memo } from 'react';
import { useController, UseControllerProps } from 'react-hook-form';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import { MultiSelect, MultiSelectProps } from '@mantine/core';

import {
  useFilteredSortedSourceItems,
  useSourceKindMap,
  useSourceOptionRenderer,
} from '@/components/sourceSelectUtils';
import { useSources } from '@/source';

function SourceMultiSelectControlledComponent({
  allowedSourceKinds,
  connectionId,
  size,
  placeholder,
  ...props
}: {
  allowedSourceKinds?: SourceKind[];
  connectionId?: string;
  size?: string;
  placeholder?: string;
} & UseControllerProps<any> &
  Omit<MultiSelectProps, 'data' | 'value' | 'onChange' | 'name'>) {
  const { data } = useSources();
  const {
    field: { value, onChange, onBlur, name, ref },
    fieldState,
  } = useController(props);

  const sourceKindMap = useSourceKindMap(data);

  const items = useFilteredSortedSourceItems({
    sources: data,
    allowedSourceKinds,
    connectionId,
  });

  const renderOption = useSourceOptionRenderer(sourceKindMap);

  return (
    <MultiSelect
      {...props}
      data={items}
      value={Array.isArray(value) ? value : []}
      onChange={onChange}
      onBlur={onBlur}
      name={name}
      ref={ref}
      error={fieldState.error?.message}
      searchable
      clearable
      placeholder={placeholder ?? 'All sources'}
      maxDropdownHeight={280}
      size={size}
      renderOption={renderOption}
      comboboxProps={{ withinPortal: false, ...props.comboboxProps }}
    />
  );
}

export const SourceMultiSelectControlled = memo(
  SourceMultiSelectControlledComponent,
);
