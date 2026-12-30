import type { ReactNode } from 'react';
import { MenuItem, TextField, type TextFieldProps } from '@material-ui/core';
import { makeStyles } from '@material-ui/core/styles';

/** The fields of the editor: small, with the label above and not inside. */

const useStyles = makeStyles(theme => ({
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 22,
    marginBottom: 2,
  },
  label: {
    fontSize: 12,
    fontWeight: 500,
    color: theme.palette.text.secondary,
  },
  // The label beside the field, for short ones in a list.
  beside: {
    display: 'grid',
    gridTemplateColumns: '110px minmax(0, 1fr)',
    alignItems: 'center',
    gap: theme.spacing(1),
    '& $head': { margin: 0, minHeight: 0 },
    '& $label': { fontSize: 13, color: theme.palette.text.primary },
  },
  // Names of classes get a number inside of the theme of Capy.
  input: {
    '& [class*="MuiInputBase-root"]': {
      fontSize: 13,
      lineHeight: 1.5,
      background: theme.palette.background.default,
    },
    '& [class*="MuiInputBase-input"]': { height: 'auto', padding: '7px 10px' },
    '& [class*="MuiSelect-select"]': { paddingRight: 28 },
    '& [class*="MuiInputBase-multiline"]': { padding: 0 },
    '& [class*="MuiOutlinedInput-notchedOutline"]': {
      borderColor: theme.palette.divider,
    },
    '& .Mui-error [class*="MuiOutlinedInput-notchedOutline"]': {
      borderColor: theme.palette.error.main,
    },
    '& [class*="MuiFormHelperText-root"]': {
      margin: '4px 0 0',
      lineHeight: 1.4,
    },
  },
}));

type InputProps = Omit<TextFieldProps, 'variant' | 'label' | 'error'> & {
  id: string;
  label: string;
  /** What is wrong with it; shown instead of the help. */
  problem?: string;
  help?: string;
  /** Beside the label, e.g. to insert something. */
  tool?: ReactNode;
  beside?: boolean;
};

export function Input({
  id,
  label,
  problem,
  help,
  tool,
  beside = false,
  SelectProps,
  ...props
}: InputProps) {
  const c = useStyles();
  return (
    <div className={beside ? c.beside : undefined}>
      <div className={c.head}>
        <label id={`${id}-name`} htmlFor={id} className={c.label}>
          {label}
        </label>
        {tool}
      </div>
      <TextField
        id={id}
        className={c.input}
        variant="outlined"
        size="small"
        fullWidth
        error={!!problem}
        helperText={problem ?? help}
        SelectProps={{
          labelId: `${id}-name`,
          displayEmpty: true,
          MenuProps: { getContentAnchorEl: null },
          ...SelectProps,
        }}
        {...props}
      />
    </div>
  );
}

export function Choice({
  options,
  onPick,
  ...props
}: Omit<InputProps, 'select' | 'onChange' | 'children'> & {
  options: { value: string; label: ReactNode; disabled?: boolean }[];
  onPick: (value: string) => void;
}) {
  return (
    <Input {...props} select onChange={e => onPick(e.target.value)}>
      {options.map(({ value, label, disabled }) => (
        <MenuItem key={value} value={value} dense disabled={disabled}>
          {label}
        </MenuItem>
      ))}
    </Input>
  );
}
