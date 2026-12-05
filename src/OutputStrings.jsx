import PasswordOutput from './PasswordOutput';

export default function OutputStrings({ values = [], bits }) {
  return <PasswordOutput values={values} bits={bits} />;
}
