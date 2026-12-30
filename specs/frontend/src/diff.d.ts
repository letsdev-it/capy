declare module 'diff' {
  export function diffArrays<T>(
    oldArr: T[],
    newArr: T[],
  ): Array<{ value: T[]; count: number; added?: boolean; removed?: boolean }>;
  export function createTwoFilesPatch(
    oldFileName: string,
    newFileName: string,
    oldStr: string,
    newStr: string,
    oldHeader?: string,
    newHeader?: string,
    options?: { context?: number },
  ): string;
}
