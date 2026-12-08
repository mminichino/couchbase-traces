import { TSource } from '@couchbase-traces/common-utils/dist/types';
import { renderHook } from '@testing-library/react';

import useFieldExpressionGenerator from '@/hooks/useFieldExpressionGenerator';
import { useJsonColumns } from '@/hooks/useMetadata';

// Mock dependencies
jest.mock('../useMetadata', () => ({
  useJsonColumns: jest.fn(),
}));

describe('useFieldExpressionGenerator', () => {
  const mockSource = {
    from: {
      databaseName: 'test_db',
      tableName: 'traces',
    },
    connection: 'conn1',
  } as TSource;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should return undefined getFieldExpression when source is undefined', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: undefined,
      isLoading: false,
    } as any);

    const { result } = renderHook(() => useFieldExpressionGenerator(undefined));

    expect(result.current.getFieldExpression).toBeUndefined();
    expect(result.current.isLoading).toBeFalsy();
  });

  it('should return isLoading true when data is loading', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: undefined,
      isLoading: true,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    expect(result.current.getFieldExpression).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });

  it('should generate JSON column expression with default convertFn (toString)', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: ['Body', 'Metadata'],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    expect(result.current.getFieldExpression).toBeDefined();
    expect(result.current.isLoading).toBeFalsy();

    const expression = result.current.getFieldExpression!(
      'Body',
      'error.message',
    );
    expect(expression).toBe('TOSTRING(`Body`.`error.message`)');
  });

  it('should generate JSON column expression with custom convertFn', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: ['Body', 'Metadata'],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    expect(result.current.getFieldExpression).toBeDefined();

    const expression = result.current.getFieldExpression!(
      'Body',
      'count',
      'toInt64',
    );
    expect(expression).toBe('TRUNC(TONUMBER(`Body`.`count`))');
  });

  it('should generate the same field access for Map-like columns', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: ['Body', 'Metadata'],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    expect(result.current.getFieldExpression).toBeDefined();

    const expression = result.current.getFieldExpression!(
      'ResourceAttributes',
      'service.name',
    );
    expect(expression).toBe('TOSTRING(`ResourceAttributes`.`service.name`)');
  });

  it('should handle mixed JSON and Map columns correctly', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: ['Body'],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    // JSON column
    const jsonExpression = result.current.getFieldExpression!('Body', 'key1');
    expect(jsonExpression).toBe('TOSTRING(`Body`.`key1`)');

    // Non-JSON columns use the same quoted access
    const mapExpression = result.current.getFieldExpression!(
      'ResourceAttributes',
      'key2',
    );
    expect(mapExpression).toBe('TOSTRING(`ResourceAttributes`.`key2`)');
  });

  it('should handle empty jsonColumns array', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: [],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    expect(result.current.getFieldExpression).toBeDefined();

    // All columns use the same quoted access
    const expression = result.current.getFieldExpression!(
      'ResourceAttributes',
      'service.name',
    );
    expect(expression).toBe('TOSTRING(`ResourceAttributes`.`service.name`)');
  });

  it('should pass correct tableConnection to useJsonColumns', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: [],
      isLoading: false,
    } as any);

    renderHook(() => useFieldExpressionGenerator(mockSource));

    expect(useJsonColumns).toHaveBeenCalledWith({
      databaseName: 'test_db',
      tableName: 'traces',
      connectionId: 'conn1',
    });
  });

  it('should handle special characters in keys correctly', () => {
    jest.mocked(useJsonColumns).mockReturnValue({
      data: ['Body'],
      isLoading: false,
    } as any);

    const { result } = renderHook(() =>
      useFieldExpressionGenerator(mockSource),
    );

    // JSON column with special characters
    const jsonExpression = result.current.getFieldExpression!(
      'Body',
      "user's key",
    );
    expect(jsonExpression).toBe("TOSTRING(`Body`.`user's key`)");

    // Non-JSON column with special characters
    const mapExpression = result.current.getFieldExpression!(
      'ResourceAttributes',
      "user's key",
    );
    expect(mapExpression).toBe("TOSTRING(`ResourceAttributes`.`user's key`)");
  });
});
