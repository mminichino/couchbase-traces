import { Control, Controller, UseFormSetValue } from 'react-hook-form';
import {
  AlertThresholdType,
  isRangeThresholdType,
} from '@couchbase-traces/common-utils/dist/types';
import {
  Alert as MantineAlert,
  NativeSelect,
  NumberInput,
  Text,
} from '@mantine/core';
import { IconInfoCircleFilled } from '@tabler/icons-react';

import { optionsToSelectData } from '@/utils';
import { ALERT_CHANNEL_OPTIONS } from '@/utils/alerts';

export const AlertThresholdConditionFields = ({
  control,
  setValue,
  thresholdType,
  threshold,
  thresholdMax,
  thresholdTypeOptions,
  intervalOptions,
  windowPhrase,
}: {
  control: Control<any>;
  setValue: UseFormSetValue<any>;
  thresholdType: string | undefined;
  threshold: number | undefined;
  thresholdMax: number | null | undefined;
  thresholdTypeOptions: Record<string, string>;
  intervalOptions: Record<string, string>;
  windowPhrase: string;
}) => (
  <>
    <Controller
      control={control}
      name="thresholdType"
      render={({ field }) => (
        <NativeSelect
          data={optionsToSelectData(thresholdTypeOptions)}
          size="xs"
          {...field}
          onChange={e => {
            field.onChange(e);
            if (
              isRangeThresholdType(e.currentTarget.value) &&
              thresholdMax == null
            ) {
              setValue('thresholdMax', (threshold ?? 0) + 1);
            }
          }}
        />
      )}
    />
    <Controller
      control={control}
      name="threshold"
      render={({ field }) => <NumberInput size="xs" w={80} {...field} />}
    />
    {isRangeThresholdType(thresholdType as AlertThresholdType) && (
      <>
        <Text size="sm" opacity={0.7}>
          and
        </Text>
        <Controller
          control={control}
          name="thresholdMax"
          render={({ field, fieldState }) => (
            <NumberInput
              size="xs"
              w={80}
              {...field}
              error={fieldState.error?.message}
            />
          )}
        />
      </>
    )}
    <Text size="sm" opacity={0.7}>
      {windowPhrase}
    </Text>
    <Controller
      control={control}
      name="interval"
      render={({ field }) => (
        <NativeSelect
          data={optionsToSelectData(intervalOptions)}
          size="xs"
          {...field}
        />
      )}
    />
    <Text size="sm" opacity={0.7}>
      via
    </Text>
    <Controller
      control={control}
      name="channels.0.type"
      render={({ field }) => (
        <NativeSelect
          data={optionsToSelectData(ALERT_CHANNEL_OPTIONS)}
          size="xs"
          {...field}
        />
      )}
    />
  </>
);

export const AlertThresholdWarnings = ({
  thresholdType,
  showGroupedByWarning,
}: {
  thresholdType: string | undefined;
  showGroupedByWarning: boolean;
}) => (
  <>
    {showGroupedByWarning &&
      (thresholdType === AlertThresholdType.BELOW ||
        thresholdType === AlertThresholdType.BELOW_OR_EQUAL ||
        thresholdType === AlertThresholdType.EQUAL ||
        thresholdType === AlertThresholdType.NOT_EQUAL) && (
        <MantineAlert
          icon={<IconInfoCircleFilled size={16} />}
          color="gray"
          py="xs"
        >
          <Text size="sm" opacity={0.7}>
            Warning: Alerts with this threshold type and a &quot;grouped
            by&quot; value will not alert for periods with no data for a group.
          </Text>
        </MantineAlert>
      )}
    {(thresholdType === AlertThresholdType.EQUAL ||
      thresholdType === AlertThresholdType.NOT_EQUAL) && (
      <MantineAlert
        icon={<IconInfoCircleFilled size={16} />}
        color="gray"
        py="xs"
      >
        <Text size="sm" opacity={0.7}>
          Note: Floating-point query results are not rounded during equality
          comparison.
        </Text>
      </MantineAlert>
    )}
  </>
);
