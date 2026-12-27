// Enable React 19 act() test mode so unit tests do not flood stderr on CI.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
