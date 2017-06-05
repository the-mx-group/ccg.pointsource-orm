var objectDiff = require('deep-diff'),
    _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES;

var CHANGE_TYPES = {
    ARRAY: 'A',
    NEW: 'N',
    EDIT: 'E',
    DELETE: 'D'
}

/**
 * Collects the value attributes according to the passed in deltas.
 * Each delta contains a path.  The values attributes are walked according to the
 * path segments.  This is basically a poor mans xpath :-).  We are not dealing with
 * a document, so it must be a manual process
 * @param deltas
 * @private
 */
function computeChange(left, right, next) {

    async.series([
        function (callback) {
            left.toJson(callback);
        },
        function (callback) {
            right.toJson(callback);
        }
    ], function (err, results) {
        if (err) {
            return next(err);
        }
        var deltas = objectDiff(results[0], results[1]);
        var tasks = [];
        _.forEach(deltas, function (delta) {

            //var v = getValueObject(delta.path, self.values);
            var kind = delta.kind;
            if (kind === CHANGE_TYPES.ARRAY) {
                var itemModOp = delta.item.kind;
                // For a delete, we must look up the values in the old record.  They will not exist in
                // the new record.  The values must be null'd
                if (itemModOp === CHANGE_TYPES.DELETE) {
                    tasks.push(function (callback) {
                        handleArrayDelete(delta, left, results[0], callback);
                    });
                } else {
                    tasks.push(function (callback) {
                        handleArrayAdd(delta, right, results[1], callback);
                    });
                }

            } else {
                // The following are for individual object/attribute changes
                if (kind === CHANGE_TYPES.DELETE) {
                    tasks.push(function (callback) {
                        handleObjectDelete(delta, left, callback);
                    });
                } else {
                    tasks.push(function (callback) {
                        right.findValueByPath(delta.path, callback);
                    });
                }
            }
        });
        async.parallel(tasks, function (err, results) {
            if (err) {
                return next(err);
            }
            var diffValues = [];
            _.forEach(results, function (r) {
                if (r) {
                    if (_.isArray(r)) {
                        diffValues = diffValues.concat(r);
                    } else {
                        diffValues.push(r);
                    }
                }
            });
            next(null, diffValues);
        })

    });
}


function findArrayAttributeForDelta(delta, instance, jsonValues, next){
    var idx = delta.index;
    instance.findValueByPath(delta.path, function (err, changedValue) {
        if (err) {
            return next(err);
        }

        // We should walk through all items to find the right match
        // Invoke the JSONPAth plus engine to get a pointer to the index.  The index must then match
        // the changed index in delta.index;

        var foundAttribute = null;
        if (changedValue && _.isArray(changedValue.items)) {

            _.forEach(changedValue.items, function (item) {
                var fieldPath = item.fieldPath;
                // If the field path is not a number, it means we likely have an expression
                var resolvedIdx = -1;
                if (isNaN(fieldPath)) {
                    var jsonPath = util.format('%s%s', delta.path.join('.'), item.fieldPath);
                    try {
                        var pointer = JSONPath({json: jsonValues, path: jsonPath, resultType: 'pointer'});
                        var segments = pointer = pointer && pointer.length === 1 && pointer[0].split('/');
                        if (segments.length > 0) {
                            resolvedIdx = Number(segments[segments.length - 1]);
                            if (itemIdx === idx) {
                                foundAttribute = item;
                                return false;
                            }
                        }
                    } catch (e) {

                    }
                } else if (fieldPath === idx) {
                    foundAttribute = changedValue.items[idx];
                    return false;
                }
            });
        }
        next(null, foundAttribute);
    });
}

/**
 * Walks the values graph for the given path
 * @param path
 * @param values
 * @returns {*}
 */
function handleArrayDelete(delta, left, leftJson, callback) {
    findArrayAttributeForDelta(delta, left, leftJson, function(err, oldValue){
        if (oldValue)
        {
            oldValue = _.cloneDeep(oldValue);
            _.forEach(oldValue.properties, function (valueObject) {
                valueObject.value = null;
            });
        }
        callback(null, oldValue);
    })
}

function handleArrayAdd(delta, right, rightJson, callback) {
    findArrayAttributeForDelta(delta, right, rightJson, callback);
}

function nullifyAttribute(attribute) {
    if (attribute.type === FIELD_TYPES.OBJECT) {
        _.forEach(attribute.properties, function (a) {
            nullifyAttribute(a);
        });
    } else if (attribute.type === FIELD_TYPES.ARRAY) {
        _.forEach(attribute.items, function (a) {
            nullifyAttribute(a);
        });
    } else {
        attribute.value = null;
    }
}

function handleObjectDelete(delta, left, callback) {
    left.findValueByPath(delta.path, function (err, oldValue) {
        var nullify = null;
        if (err) {
            return callback(err);
        }
        if (oldValue) {
            oldValue = _.cloneDeep(oldValue);
            if (oldValue.type === FIELD_TYPES.ARRAY) {
                nullify = oldValue.items;

            } else if (oldValue.type === FIELD_TYPES.OBJECT) {
                nullify = oldValue.properties;
            } else {
                nullify = [oldValue];
            }
            if (nullify) {
                _.forEach(nullify, function (item) {
                    nullifyAttribute(item);
                });
            }

        }
        callback(null, nullify);
    });
}

module.exports = {
    computeChange: computeChange
}